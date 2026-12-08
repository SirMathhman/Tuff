import assert from "node:assert/strict";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { Err, Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type {
  CallNode,
  DeclarationAnnotation,
  FunctionDeclNode,
  FunctionParameter,
  ProgramNode,
  StatementNode,
  StructDeclNode,
  TypeAliasDeclNode,
} from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import { emit, link, lookup, newBlock, newLocal } from "../core/context.ts";
import type { CheckContext, FunctionSignature } from "../core/context.ts";
import { resolveAnnotationType } from "../core/annotations.ts";
import { fail, failCoded, type Checked } from "../core/shared.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import {
  expandAliasAnnotation,
  fnType,
  hasInferred,
  INFERRED,
  isStringHandle,
  sliceType,
  substituteType,
  typeName,
  typeForAnnotation,
  type Type,
} from "../core/types.ts";
import type { RefOrigin } from "../core/ir.ts";

/** A collected declaration node: a function, a struct, or a type alias. */
export type CollectedDecl = FunctionDeclNode | StructDeclNode | TypeAliasDeclNode;

/**
 * Declares one function in the flat namespace, rejecting a duplicate name.
 * Every signature annotation is expanded through the alias registry first, so
 * the boundary rules read the type each name names; a signature may also name
 * the function's type parameters, which resolve to the symbolic kind.
 * @param context - The checking context receiving the signature.
 * @param node - The declaration node.
 * @returns Success or the first diagnostic.
 */
function declareFunction(context: CheckContext, node: FunctionDeclNode): Result<void, Diagnostic> {
  const existing = context.declarations.functions.get(node.name);
  if (existing !== undefined) {
    return fail(
      `Function '${node.name}' is declared twice`,
      "function names form one flat namespace, so two declarations collide",
      "rename one of the functions or delete the duplicate",
      node.span,
    );
  }
  const typeParams = new Set(node.typeParams ?? []);
  // A signature sees the annotation each name names: an alias is a pure
  // expansion, so the boundary rules read the same whether a name was written
  // directly or through an alias. Collection proved the registry acyclic.
  const params = node.params.map((p) => ({
    ...p,
    annotation: expandAliasAnnotation(context.declarations.aliases, p.annotation),
  }));
  const ret =
    node.ret === undefined
      ? undefined
      : expandAliasAnnotation(context.declarations.aliases, node.ret);
  const annotations = [...params.map((p) => p.annotation), ...(ret ? [ret] : [])].flatMap(
    flattenAnnotation,
  );
  if (annotations.some((annotation) => annotation.array !== undefined)) {
    return failCoded(
      "type.arrayUnsupported",
      `Function '${node.name}' cannot mention an array in its signature`,
      "parameters and results cross the call boundary as scalars or references, which arrays are not yet",
      "pass or return individual elements instead, like 'xs[0]'",
      node.span,
    );
  }
  if (annotations.some((annotation) => annotation.tuple !== undefined)) {
    return fail(
      `Function '${node.name}' cannot mention a tuple in its signature`,
      "parameters and results cross the call boundary as scalars or references, which tuples are not yet",
      "pass or return individual elements instead, like 't.0'",
      node.span,
    );
  }
  // A slice element must be a scalar or '*Str', as array elements are; a
  // slice annotation itself carries no name, so the loop below skips it.
  if (
    annotations.some((a) => a.slice !== undefined && !isSignatureSliceElement(a.slice, typeParams))
  ) {
    return fail(
      `Function '${node.name}' cannot mention a slice whose element is not a scalar or '*Str' in its signature`,
      "parameters and results cross the call boundary as scalars or references, and a slice element must be one too, as array elements are",
      "use a slice of a scalar or string handle, like '*[I32]' or '*[*Str]'",
      node.span,
    );
  }
  // A bare struct name parses now that signatures may mention them; a struct
  // value itself cannot cross the call boundary yet, so it is rejected here.
  // A type parameter is no struct — it stands for whatever a call site
  // instantiates — so it passes. A nested function type carries no name of
  // its own, so it is skipped; its inner annotations were flattened in and
  // validated by these same checks.
  for (const annotation of annotations) {
    if (
      annotation.fn === undefined &&
      annotation.slice === undefined &&
      !isBaseTypeName(annotation.name) &&
      !typeParams.has(annotation.name)
    ) {
      return fail(
        `Function '${node.name}' cannot mention struct '${annotation.name}' in its signature`,
        "parameters and results cross the call boundary as scalars or references, which structs are not yet",
        "pass or return individual fields instead, like 'pt.x'",
        node.span,
      );
    }
  }
  for (const annotation of [...params.map((p) => p.annotation), ...(ret ? [ret] : [])]) {
    const unsound = rejectAnnotationConditions(annotation);
    if (unsound) return unsound;
  }
  const unrelated = unrelatedResultTag(params, ret);
  if (unrelated !== undefined) {
    return failCoded(
      "type.lifetimeUnrelated",
      `Function '${node.name}' returns a reference tagged '${unrelated}' that no parameter carries`,
      "a result may only borrow from a lifetime one of its parameters carries, so an unrelated lifetime would let it outlive its target",
      `tag a parameter with '${unrelated}', e.g. '(p : *${unrelated} I32)', or tag the result with a lifetime a parameter carries`,
      node.span,
    );
  }
  // The checks above validated every non-function annotation, so signatureType
  // sees base names and type parameters only.
  context.declarations.functions.set(node.name, {
    node,
    paramTypes: params.map((p) => signatureType(p.annotation, typeParams)),
    ret: ret === undefined ? undefined : signatureType(ret, typeParams),
  });
  return Ok(undefined);
}

/**
 * Finds a lifetime tag on the result that no parameter carries, the one shape
 * a result cannot borrow from soundly. The expanded annotations are inspected,
 * so a tag carried by an alias's target counts like one written directly.
 * @param params - The expanded parameters.
 * @param ret - The expanded result annotation, when written.
 * @returns The first such tag name, or undefined when every result tag is carried by a parameter.
 */
function unrelatedResultTag(
  params: readonly FunctionParameter[],
  ret: DeclarationAnnotation | undefined,
): string | undefined {
  if (ret === undefined) return undefined;
  const paramTags = new Set(
    params
      .flatMap((p) => flattenAnnotation(p.annotation))
      .flatMap((a) => a.pointers.flatMap((level) => level.lifetime ?? [])),
  );
  return flattenAnnotation(ret)
    .flatMap((a) => a.pointers.flatMap((level) => level.lifetime ?? []))
    .find((tag) => !paramTags.has(tag));
}

/**
 * Tests whether a slice annotation's element may cross a call boundary: a
 * scalar base name or the function's type parameter, or an immutable string
 * handle '*Str' as array elements are.
 * @param element - The slice annotation's element.
 * @param params - The function's type-parameter names.
 * @returns True when the element is a scalar name, a type parameter, or '*Str'.
 */
function isSignatureSliceElement(
  element: DeclarationAnnotation,
  params: ReadonlySet<string>,
): boolean {
  if (
    element.array !== undefined ||
    element.tuple !== undefined ||
    element.fn !== undefined ||
    element.slice !== undefined
  )
    return false;
  if (element.pointers.length === 0)
    return isBaseTypeName(element.name) || params.has(element.name);
  return element.pointers.length === 1 && !element.pointers[0]!.mutable && element.name === "Str";
}

/**
 * Flattens one annotation and every annotation nested inside a function
 * type's parameters or result into a single list, so a signature rule reads
 * the same whether an annotation was written at the top level or inside a
 * function type.
 * @param annotation - The annotation to flatten.
 * @returns The annotation followed by its nested annotations, depth first.
 */
function flattenAnnotation(annotation: DeclarationAnnotation): DeclarationAnnotation[] {
  const nested =
    annotation.fn === undefined
      ? []
      : annotation.fn.params
          .flatMap(flattenAnnotation)
          .concat(flattenAnnotation(annotation.fn.ret));
  return [annotation, ...nested];
}

/**
 * Builds the static type a signature annotation demands. A function type maps
 * to its parameters and result built the same way, and a slice maps to its
 * element built the same way; any other annotation was validated to carry a
 * base name or one of the function's type parameters.
 * @param annotation - The written annotation.
 * @param params - The function's type-parameter names, which an annotation
 * name may stand for.
 * @returns The type the annotation demands.
 */
function signatureType(annotation: DeclarationAnnotation, params: ReadonlySet<string>): Type {
  if (annotation.fn !== undefined) {
    return fnType(
      annotation.fn.params.map((p) => signatureType(p, params)),
      signatureType(annotation.fn.ret, params),
    );
  }
  if (annotation.slice !== undefined) {
    return sliceType(annotation.pointers, signatureType(annotation.slice, params));
  }
  if (isBaseTypeName(annotation.name) || params.has(annotation.name)) {
    const { pointers, name, array, refinements } = annotation;
    return typeForAnnotation(pointers, name, array, refinements);
  }
  assert.fail(`Internal fault: signature annotation '${annotation.name}' has no base name`);
}

/**
 * Walks a declaration collection pass, invoking `declare` on each function,
 * struct, or type alias node found anywhere in the program — inside bodies,
 * blocks used as expressions, and match arms alike — since declarations are
 * collected globally before any checking.
 * @param context - The checking context receiving the declarations.
 * @param declare - The hook declaring one collected node.
 */
interface WalkPass {
  /** Declares one collected function, struct, or type alias node. */
  declare: (node: CollectedDecl) => Result<void, Diagnostic>;
}

/**
 * Visits every statement in a sequence for collected declarations.
 * @param pass - The walking pass carrying the declare hook.
 * @param body - The statements to walk.
 * @returns Success or the first declaration diagnostic.
 */
function visitStatements(pass: WalkPass, body: readonly StatementNode[]): Result<void, Diagnostic> {
  for (const node of body) {
    const visited = visit(pass, node);
    if (!visited.ok) return visited;
  }
  return Ok(undefined);
}

/**
 * Walks a structural node's children looking for declarations, since they are
 * collected globally before any checking. Every other statement kind is
 * handled by visitChildren.
 * @param pass - The walking pass carrying the declare hook.
 * @param node - The node to walk.
 * @returns Success or the first declaration diagnostic.
 */
function visit(pass: WalkPass, node: StatementNode | ProgramNode): Result<void, Diagnostic> {
  switch (node.kind) {
    case "functionDecl": {
      const declared = pass.declare(node);
      return declared.ok ? visit(pass, node.body) : declared;
    }
    case "structDecl":
      return pass.declare(node);
    case "typeAlias":
      return pass.declare(node);
    case "block":
    case "program":
      return visitStatements(pass, node.body);
    case "if": {
      const consequent = visit(pass, node.consequent);
      return !consequent.ok || node.alternate === undefined
        ? consequent
        : visit(pass, node.alternate);
    }
    case "while":
      return visit(pass, node.body);
    case "match":
      return visitStatements(
        pass,
        node.arms.map((arm) => arm.body),
      );
    case "variableDecl":
      return visit(pass, node.init);
    default:
      return visitChildren(pass, node);
  }
}

/**
 * Visits the children of every non-structural statement, so declarations hide
 * inside values and expressions are still found.
 * @param pass - The walking pass carrying the declare hook.
 * @param node - The node to walk.
 * @returns Success or the first declaration diagnostic.
 */
function visitChildren(pass: WalkPass, node: StatementNode): Result<void, Diagnostic> {
  switch (node.kind) {
    case "assign":
    case "compoundAssign":
    case "derefAssign":
    case "indexAssign":
    case "fieldAssign":
    case "tupleAssign":
      return visit(pass, node.value);
    case "index": {
      const target = visit(pass, node.target);
      return target.ok ? visit(pass, node.index) : target;
    }
    case "fieldAccess":
    case "tupleAccess":
      return visit(pass, node.target);
    case "arrayLiteral":
    case "tupleLiteral":
      return visitStatements(pass, node.elements);
    case "structLiteral":
      return visitStatements(
        pass,
        node.entries.map((entry) => entry.value),
      );
    case "call":
      return visitStatements(pass, node.args);
    case "binary": {
      const left = visit(pass, node.left);
      return left.ok ? visit(pass, node.right) : left;
    }
    case "unary":
    case "deref":
    case "isType":
      return visit(pass, node.operand);
    default:
      return Ok(undefined);
  }
}

/**
 * Collects every function declaration in a program into the context's flat
 * name namespace, so calls resolve regardless of declaration order.
 * @param context - The checking context receiving the signatures.
 * @param program - The parsed program.
 * @returns Success or the first duplicate-declaration diagnostic.
 */
export function collectFunctions(
  context: CheckContext,
  program: ProgramNode,
): Result<void, Diagnostic> {
  // The struct walker collects declarations of the other kind.
  return walkDeclarations(context, program, (node) =>
    node.kind === "functionDecl" ? declareFunction(context, node) : Ok(undefined),
  );
}

/**
 * Walks every collected declaration in a program through the given hook.
 * @param context - The checking context receiving the declarations.
 * @param program - The parsed program.
 * @param declare - The hook declaring each collected node.
 * @returns Success or the first declaration diagnostic.
 */
export function walkDeclarations(
  context: CheckContext,
  program: ProgramNode,
  declare: WalkPass["declare"],
): Result<void, Diagnostic> {
  return visit({ declare }, program);
}

/**
 * Rejects a body result that cannot cross the call boundary: arrays and tuples
 * are not yet, and a reference or slice whose storage lives in the call's own
 * scope would dangle after the return. A string handle is exempt, since a
 * handle points at no storage and cannot dangle.
 * @param sig - The signature whose body produced the result.
 * @param type - The body's result type.
 * @param origin - Which frame the result's storage came from, when it has one.
 * @returns Success when the result may cross, or the rejection diagnostic.
 */
function rejectBoundaryResult(
  sig: FunctionSignature,
  type: Type,
  origin: RefOrigin | undefined,
): Result<void, Diagnostic> {
  if (type.kind === "array") {
    return failCoded(
      "type.arrayUnsupported",
      `Function '${sig.node.name}' cannot return an array`,
      "a function's result crosses the call boundary as a scalar or reference, which arrays are not yet",
      "return one element of the array instead, like 'xs[0]'",
      sig.node.body.span,
    );
  }
  if (type.kind === "tuple") {
    return fail(
      `Function '${sig.node.name}' cannot return a tuple`,
      "a function's result crosses the call boundary as a scalar or reference, which tuples are not yet",
      "return one element of the tuple instead, like 't.0'",
      sig.node.body.span,
    );
  }
  if (type.kind === "ref" && origin !== "caller" && !isStringHandle(type)) {
    return failCoded(
      "type.referenceEscape",
      `Function '${sig.node.name}' cannot return a reference into its own scope`,
      "a reference created inside the call points at storage that ends when the call returns",
      "return a reference received from a caller, or a scalar value",
      sig.node.body.span,
    );
  }
  if (type.kind === "slice" && origin !== "caller") {
    return failCoded(
      "type.referenceEscape",
      `Function '${sig.node.name}' cannot return a slice into its own scope`,
      "a slice created inside the call points at storage that ends when the call returns",
      "return a slice received from a caller, or a scalar value",
      sig.node.body.span,
    );
  }
  return Ok(undefined);
}

/**
 * Lowers one function body into its own region of the flow graph: parameters
 * become locals fed by call sites, the tail becomes the result, and scope ends
 * drop the frame. Recursion is safe because the region exists before the body
 * is checked. A reference tail must point into the caller's storage; a
 * reference created inside the body would dangle after the return.
 * @param context - The checking context.
 * @param sig - The signature whose body should be lowered.
 * @param core - The core checker callbacks for adoption and recursion.
 * @returns Success or the first diagnostic from the body.
 */
export function lowerFunction(
  context: CheckContext,
  sig: FunctionSignature,
  core: LiteralCore,
): Result<void, Diagnostic> {
  if (sig.lowered === true) return Ok(undefined);
  sig.lowered = true;
  const entry = newBlock(context);
  const exit = newBlock(context);
  const paramLocals = sig.node.params.map((p) => newLocal(context, p.name));
  sig.entry = entry;
  sig.exit = exit;
  sig.paramLocals = paramLocals;
  sig.resultLocal = newLocal(context);

  const outerCurrent = context.current;
  const outerScope = context.scope;
  // A body's 'break' and 'continue' statements target only loops inside that
  // body, so the caller's enclosing loops are hidden while the body lowers,
  // and a value position from an enclosing construct does not leak into the body.
  const outerLoops = context.position.loops;
  const outerValuePosition = context.position.valuePosition;
  const outerTypeParams = context.position.typeParams;
  const outerLowering = context.position.lowering;
  const restore = (): void => {
    context.current = outerCurrent;
    context.scope = outerScope;
    context.position.fnDepth--;
    context.position.loops = outerLoops;
    context.position.valuePosition = outerValuePosition;
    context.position.typeParams = outerTypeParams;
    context.position.lowering = outerLowering;
  };
  context.position.loops = [];
  context.position.valuePosition = false;
  context.current = entry;
  // A generic body's annotations resolve its type parameters to the symbolic
  // kind, and a bare call to this function — recursion — defaults to them.
  context.position.typeParams = sig.node.typeParams ?? [];
  context.position.lowering = sig.node.name;
  // The body sees its parameters and the flat function namespace only: a
  // recursive call re-enters this same region, so there is no single outer
  // scope whose names a body could resolve to.
  context.scope = { names: new Map(), locals: [...paramLocals] };
  context.position.fnDepth++;
  sig.node.params.forEach((param, index) => {
    context.scope.names.set(param.name, {
      local: paramLocals[index]!,
      type: sig.paramTypes[index]!,
      mutable: false,
      origin: "caller",
    });
  });

  // An omitted return annotation defers the decision: the body runs against no
  // demanded type, and a concrete result becomes the function's return type.
  const body =
    sig.ret === undefined
      ? core.checkNode(context, sig.node.body)
      : checkAssigned(core, context, sig.node.body, sig.ret, `Body of '${sig.node.name}'`);
  if (!body.ok) {
    restore();
    return body;
  }
  const { type, temp, origin } = body.value;
  const rejected = rejectBoundaryResult(sig, type, origin);
  if (!rejected.ok) {
    restore();
    return Err(rejected.error);
  }
  if (sig.ret === undefined && !hasInferred(type)) sig.ret = type;
  if (temp !== undefined) {
    emit(context, {
      kind: "store",
      dest: { local: sig.resultLocal!, derefs: 0 },
      src: temp,
      span: sig.node.body.span,
    });
  }
  for (const local of context.scope.locals.reverse()) {
    emit(context, { kind: "drop", local, span: sig.node.span });
  }
  link(context, context.current, exit);
  restore();
  return Ok(undefined);
}

/**
 * Resolves a call's written type arguments against the callee's declared type
 * parameters. Every call of a generic function names its type arguments: a
 * bare call is lawful only for recursion, a bare call inside the callee's own
 * body, where the symbolic types stand as written.
 * @param context - The checking context holding the registries and the
 * type-parameter scope of the body being lowered.
 * @param node - The call expression.
 * @param declared - The callee's declared type-parameter names, in order.
 * @returns The substitution map for the callee's parameters, undefined when the
 * symbolic types stand as written, or a diagnostic.
 */
function instantiateTypeArguments(
  context: CheckContext,
  node: CallNode,
  declared: readonly string[],
): Result<Map<string, Type> | undefined, Diagnostic> {
  if (node.typeArgs === undefined) {
    if (declared.length === 0 || context.position.lowering === node.callee) return Ok(undefined);
    return failCoded(
      "type.arityMismatch",
      `Function '${node.callee}' is generic — supply ${declared.length} type argument${declared.length === 1 ? "" : "s"}`,
      "every call of a generic function names its type arguments: none are inferred",
      `write '${node.callee}<...>(' naming one type argument per declared parameter`,
      node.span,
    );
  }
  if (declared.length === 0) {
    return failCoded(
      "type.arityMismatch",
      `Function '${node.callee}' takes no type arguments`,
      `the call names ${node.typeArgs.length}, but '${node.callee}' declares no type parameters`,
      `drop the '<...>', or declare type parameters on '${node.callee}'`,
      node.span,
    );
  }
  if (node.typeArgs.length !== declared.length) {
    const expected = declared.length;
    return failCoded(
      "type.arityMismatch",
      `Function '${node.callee}' expects ${expected} type argument${expected === 1 ? "" : "s"}, got ${node.typeArgs.length}`,
      "each type parameter needs exactly one type argument",
      `call '${node.callee}' with ${expected} type argument${expected === 1 ? "" : "s"}`,
      node.span,
    );
  }
  const substitutions = new Map<string, Type>();
  for (const [index, arg] of node.typeArgs.entries()) {
    const resolved = resolveAnnotationType(context, { pointers: [], name: arg }, node.span);
    if (!resolved.ok) return Err(resolved.error);
    substitutions.set(declared[index]!, resolved.value);
  }
  return Ok(substitutions);
}

/**
 * Checks one call site: the callee must be declared, its type arguments must
 * name exactly one type per declared parameter, arity must match, every
 * argument adopts its substituted parameter type like a 'let' initializer, and
 * control flows into the callee's lowered region and back out on return. The
 * lowered region is structural and substitution-invariant: each call site
 * reads the symbolic types with its own substitutions applied. When a variable
 * of the callee's name is in scope — shadowing the function, as in reads — or
 * no function carries the name, the call goes through the variable holding a
 * function value instead.
 * @param context - The checking context.
 * @param node - The call expression.
 * @param core - The core checker callbacks.
 * @returns The call's result value or a diagnostic.
 */
export function checkCall(context: CheckContext, node: CallNode, core: LiteralCore): Checked {
  // A variable in scope shadows a declared function in call position, the
  // same precedence reads use: the call goes through the stored value.
  if (lookup(context, node.callee, node.span).ok) return checkValueCall(context, node, core);
  const sig = context.declarations.functions.get(node.callee);
  if (sig === undefined) return checkValueCall(context, node, core);
  const instantiated = instantiateTypeArguments(context, node, sig.node.typeParams ?? []);
  if (!instantiated.ok) return instantiated;
  const substitutions = instantiated.value;
  const count = sig.paramTypes.length;
  if (node.args.length !== count) {
    return failCoded(
      "type.arityMismatch",
      `Function '${node.callee}' expects ${count} argument${count === 1 ? "" : "s"}, got ${node.args.length}`,
      "each parameter needs exactly one argument",
      `call '${node.callee}' with ${count} argument${count === 1 ? "" : "s"}`,
      node.span,
    );
  }
  const paramTypes =
    substitutions === undefined
      ? sig.paramTypes
      : sig.paramTypes.map((t) => substituteType(t, substitutions));
  const lowered = lowerFunction(context, sig, core);
  if (!lowered.ok) return Err(lowered.error);

  for (const [index, arg] of node.args.entries()) {
    const checked = checkAssigned(
      core,
      context,
      arg,
      paramTypes[index]!,
      `Argument ${index + 1} of '${node.callee}'`,
    );
    if (!checked.ok) return checked;
    const { temp } = checked.value;
    if (temp !== undefined) {
      emit(context, {
        kind: "store",
        dest: { local: sig.paramLocals![index]!, derefs: 0 },
        src: temp,
        span: node.span,
      });
    }
  }
  link(context, context.current, sig.entry!);
  context.current = newBlock(context);
  link(context, sig.exit!, context.current);
  const ret = sig.ret;
  // Only reachable inside an inference pass: the callee's own type is not pinned.
  if (ret === undefined) return Ok({ type: INFERRED });
  const result = substitutions === undefined ? ret : substituteType(ret, substitutions);
  return result.kind === "ref" || result.kind === "slice"
    ? Ok({ type: result, temp: sig.resultLocal!, origin: "caller" })
    : Ok({ type: result });
}

/**
 * Checks a call whose callee names no declared function: the callee must name
 * a variable in scope holding a function value, whose parameter and result
 * types the arguments and result then follow. No IR region is stitched — the
 * callee is only known at run time — so the call contributes nothing to the
 * flow graph, and a reference result carries no caller origin the borrow
 * check could verify.
 * @param context - The checking context.
 * @param node - The call expression.
 * @param core - The core checker callbacks.
 * @returns The call's result value or a diagnostic.
 */
function checkValueCall(context: CheckContext, node: CallNode, core: LiteralCore): Checked {
  const variable = lookup(context, node.callee, node.span);
  if (!variable.ok) {
    return failCoded(
      "type.undefinedFunction",
      `Undefined function '${node.callee}'`,
      "no 'fn' declaration of that name exists anywhere in the program, and no variable of that name is in scope",
      `declare it as 'fn ${node.callee}(...) : Type => expr', or assign a function to '${node.callee}' first`,
      node.span,
    );
  }
  const type = variable.value.type;
  if (type.kind !== "fn") {
    return failCoded(
      "type.mismatch",
      `Cannot call a value of type ${typeName(type)}`,
      "only a function value can be called: a declared function's name, or a variable holding one",
      "call a declared function by name, or store a function in a variable of type '(T, ...) => R'",
      node.span,
    );
  }
  if (node.typeArgs !== undefined) {
    return failCoded(
      "type.mismatch",
      `Cannot supply type arguments to '${node.callee}'`,
      "the call goes through a stored function value, and values carry no type parameters",
      `call the declared function by name with its type arguments, or drop the '<...>'`,
      node.span,
    );
  }
  const count = type.params.length;
  if (node.args.length !== count) {
    return failCoded(
      "type.arityMismatch",
      `Call through '${node.callee}' expects ${count} argument${count === 1 ? "" : "s"}, got ${node.args.length}`,
      "each parameter of the stored function needs exactly one argument",
      `call '${node.callee}' with ${count} argument${count === 1 ? "" : "s"}`,
      node.span,
    );
  }
  for (const [index, arg] of node.args.entries()) {
    const checked = checkAssigned(
      core,
      context,
      arg,
      type.params[index]!,
      `Argument ${index + 1} of '${node.callee}'`,
    );
    if (!checked.ok) return checked;
  }
  // A dynamic call contributes no instruction to the flow graph, so a
  // reference result would stay live with no loan the borrow check could see.
  // String handles carry no storage, so they are sound; an inferred result
  // defers with the rest of inference rather than failing here.
  if (type.ret.kind === "slice" || (type.ret.kind === "ref" && !isStringHandle(type.ret))) {
    const what = type.ret.kind === "slice" ? "a slice" : "a reference";
    return fail(
      `Call through '${node.callee}' cannot return ${what}`,
      "a dynamic call contributes no instruction to the flow graph, so the result would stay live with no loan the borrow check could see",
      "call the function by its declared name, or return a scalar or string handle",
      node.span,
    );
  }
  return Ok({ type: type.ret });
}
