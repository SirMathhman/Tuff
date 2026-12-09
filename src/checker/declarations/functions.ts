import assert from "node:assert/strict";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { Err, Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  DeclarationAnnotation,
  FunctionDeclNode,
  FunctionParameter,
  ProgramNode,
  StatementNode,
  StructDeclNode,
  TypeAliasDeclNode,
} from "../../parser/ast.ts";
import { isBaseTypeName } from "../../type-names.ts";
import {
  rejectUnresolvedInstantiation,
  resolveAnnotationType,
  resolveStructInstantiation,
} from "../core/annotations.ts";
import { emit, link, newBlock, newLocal } from "../core/context.ts";
import type { CheckContext, FunctionSignature } from "../core/context.ts";
import { fail, failCoded } from "../core/shared.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import {
  expandAliasAnnotation,
  fnType,
  hasInferred,
  isStringHandle,
  sliceType,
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
  // An instantiation that did not expand — a bare or short alias use, or type
  // arguments on a name that declares none — is rejected here, before any
  // shape or struct gate can misname it. The struct gate owns struct names.
  for (const annotation of annotations) {
    const unresolved = rejectUnresolvedInstantiation(context, annotation, node.span, typeParams);
    if (unresolved !== undefined) return unresolved;
    // The '[N]' length suffix stands on a variable binding only, and the
    // signature path resolves base names directly, so the check runs here
    // before signatureType reads the suffix as a bare '*Str' in silence.
    if (annotation.strLength !== undefined || annotation.slice?.strLength !== undefined) {
      return failCoded(
        "type.strLengthUnsupported",
        `Function '${node.name}' cannot use '*Str[N]' in its signature`,
        "a length fact is proven where a value enters a 'let' binding or is assigned back to one; parameters and results cross the call boundary with no proof path, and the suffix would read as a bare '*Str'",
        "use '*Str' in the signature, and check '.length' where the string is made",
        node.span,
      );
    }
  }
  // Arrays cross the call boundary: a parameter receives a copy of the
  // argument's array, and a result copies the body's array out before the
  // frame drops, so no storage escapes a call.
  if (annotations.some((annotation) => annotation.tuple !== undefined)) {
    return fail(
      `Function '${node.name}' cannot mention a tuple in its signature`,
      "parameters and results cross the call boundary as scalars, references, or arrays, which tuples are not yet",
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
      "parameters and results cross the call boundary as scalars, references, or arrays, and a slice element must be a scalar or '*Str', as array elements are",
      "use a slice of a scalar or string handle, like '*[I32]' or '*[*Str]'",
      node.span,
    );
  }
  const structGate = rejectStructAnnotations(
    context,
    annotations,
    typeParams,
    node.name,
    node.span,
  );
  if (!structGate.ok) return structGate;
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
  // sees base names, type parameters, and declared structs only.
  context.declarations.functions.set(node.name, {
    node,
    paramTypes: params.map((p) => signatureType(p.annotation, typeParams, context, node.span)),
    ret: ret === undefined ? undefined : signatureType(ret, typeParams, context, node.span),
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
 * Applies the signature's struct rule to every flattened annotation. A
 * declared struct name crosses the call boundary by value — a parameter
 * receives a copy of the record and a result copies out — so it stands in a
 * signature. A generic struct crosses only as an instantiation: the shared
 * resolver rejects a bare name, stray or wrong-count type arguments, and
 * non-scalar arguments with its own messages. An argument naming one of the
 * declaration's type parameters stands as the symbolic kind, exactly as an
 * annotation inside the body does, so the resolution window carries them for
 * the walk. A name outside base names, the declaration's own type parameters,
 * and the struct registry — a type parameter leaked from an enclosing
 * declaration, which a nested signature cannot name — is rejected here.
 * @param context - The checking context holding the struct registry.
 * @param annotations - The flattened signature annotations.
 * @param typeParams - The declaring function's type-parameter names.
 * @param functionName - The declaration's name, for diagnostics.
 * @param span - The declaration's span, for diagnostics.
 * @returns Success or the first diagnostic.
 */
function rejectStructAnnotations(
  context: CheckContext,
  annotations: readonly DeclarationAnnotation[],
  typeParams: ReadonlySet<string>,
  functionName: string,
  span: SourceSpan,
): Result<void, Diagnostic> {
  const outerTypeParams = context.position.typeParams;
  context.position.typeParams = [...outerTypeParams, ...typeParams];
  try {
    for (const annotation of annotations) {
      if (
        annotation.fn !== undefined ||
        annotation.slice !== undefined ||
        isBaseTypeName(annotation.name) ||
        typeParams.has(annotation.name)
      )
        continue;
      const struct = context.declarations.structs.get(annotation.name);
      if (struct === undefined) {
        return fail(
          `Function '${functionName}' cannot mention type '${annotation.name}' in its signature`,
          `a signature names base names, the declaration's own type parameters, and declared structs, and '${annotation.name}' names none of them here`,
          "declare it with its own type parameters, or annotate with a base or struct type",
          span,
        );
      }
      if (annotation.typeArgs !== undefined || (struct.node.typeParams ?? []).length > 0) {
        const resolved = resolveStructInstantiation(
          context,
          annotation.name,
          annotation.typeArgs,
          span,
        );
        if (!resolved.ok) return Err(resolved.error);
      }
    }
    return Ok(undefined);
  } finally {
    context.position.typeParams = outerTypeParams;
  }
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
 * to its parameters and result built the same way, a slice maps to its element
 * built the same way, and a declared struct name maps to the struct value —
 * a generic instantiation's arguments resolving the same way the gate did, a
 * type parameter standing as the symbolic kind; any other annotation was
 * validated to carry a base name or one of the function's type parameters.
 * @param annotation - The written annotation.
 * @param params - The function's type-parameter names, which an annotation
 * name may stand for.
 * @param context - The checking context holding the struct registry.
 * @param span - The declaration's span, for a struct argument's resolution.
 * @returns The type the annotation demands.
 */
function signatureType(
  annotation: DeclarationAnnotation,
  params: ReadonlySet<string>,
  context: CheckContext,
  span: SourceSpan,
): Type {
  if (annotation.fn !== undefined) {
    return fnType(
      annotation.fn.params.map((p) => signatureType(p, params, context, span)),
      signatureType(annotation.fn.ret, params, context, span),
    );
  }
  if (annotation.slice !== undefined) {
    return sliceType(annotation.pointers, signatureType(annotation.slice, params, context, span));
  }
  if (isBaseTypeName(annotation.name) || params.has(annotation.name)) {
    const { pointers, name, array, refinements } = annotation;
    return typeForAnnotation(pointers, name, array, refinements);
  }
  const struct = context.declarations.structs.get(annotation.name);
  if (struct !== undefined) {
    const declared = struct.node.typeParams ?? [];
    if (declared.length === 0) return { kind: "struct", name: annotation.name };
    const typeArgs: Type[] = [];
    for (const arg of annotation.typeArgs ?? []) {
      if (params.has(arg)) {
        typeArgs.push({ kind: "param", name: arg });
        continue;
      }
      const resolved = resolveAnnotationType(context, { pointers: [], name: arg }, span);
      assert(resolved.ok, `Internal fault: struct argument '${arg}' did not resolve`);
      typeArgs.push(resolved.value);
    }
    return { kind: "struct", name: annotation.name, typeArgs };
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
    case "for":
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
 * Rejects a body result that cannot cross the call boundary: tuples are not
 * yet, and a reference or slice whose storage lives in the call's own scope
 * would dangle after the return. An array crosses by value — reading it copies
 * — so its result never aliases the frame, and a string handle is exempt,
 * since a handle points at no storage and cannot dangle. Shared by named
 * functions and lambda bodies, so both reject the same results the same way.
 * @param subject - Names the returning construct in the diagnostic, e.g. "Function 'f'" or "a lambda".
 * @param span - Where the body is written, for the diagnostic.
 * @param type - The body's result type.
 * @param origin - Which frame the result's storage came from, when it has one.
 * @returns Success when the result may cross, or the rejection diagnostic.
 */
export function rejectBoundaryResult(
  subject: string,
  span: SourceSpan,
  type: Type,
  origin: RefOrigin | undefined,
): Result<void, Diagnostic> {
  if (type.kind === "tuple") {
    return fail(
      `${subject} cannot return a tuple`,
      "a result crosses the call boundary as a scalar, reference, or array, which tuples are not yet",
      "return one element of the tuple instead, like 't.0'",
      span,
    );
  }
  if (type.kind === "ref" && origin !== "caller" && !isStringHandle(type)) {
    return failCoded(
      "type.referenceEscape",
      `${subject} cannot return a reference into its own scope`,
      "a reference created inside the call points at storage that ends when the call returns",
      "return a reference received from a caller, or a scalar value",
      span,
    );
  }
  if (type.kind === "slice" && origin !== "caller") {
    return failCoded(
      "type.referenceEscape",
      `${subject} cannot return a slice into its own scope`,
      "a slice created inside the call points at storage that ends when the call returns",
      "return a slice received from a caller, or a scalar value",
      span,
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
  const rejected = rejectBoundaryResult(
    `Function '${sig.node.name}'`,
    sig.node.body.span,
    type,
    origin,
  );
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
