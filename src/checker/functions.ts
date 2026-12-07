import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { CallNode, FunctionDeclNode, ProgramNode, StatementNode } from "../parser/ast.ts";
import { emit, link, newBlock, newLocal } from "./context.ts";
import type { CheckContext, FunctionSignature } from "./context.ts";
import { fail, failCoded, type Checked } from "./shared.ts";
import { checkAssigned, type LiteralCore } from "./literals.ts";
import { hasInferred, INFERRED, typeForAnnotation } from "./types.ts";

/**
 * Declares one function in the flat namespace, rejecting a duplicate name.
 * @param context - The checking context receiving the signature.
 * @param node - The declaration node.
 * @returns Success or the duplicate-declaration diagnostic.
 */
function declareFunction(context: CheckContext, node: FunctionDeclNode): Result<void, Diagnostic> {
  const existing = context.functions.get(node.name);
  if (existing !== undefined) {
    return fail(
      `Function '${node.name}' is declared twice`,
      "function names form one flat namespace, so two declarations collide",
      "rename one of the functions or delete the duplicate",
      node.span,
    );
  }
  const arrayed = node.params.find((p) => p.annotation.array !== undefined)?.annotation ?? node.ret;
  if (arrayed?.array !== undefined) {
    return failCoded(
      "type.arrayUnsupported",
      `Function '${node.name}' cannot mention an array in its signature`,
      "parameters and results cross the call boundary as scalars or references, which arrays are not yet",
      "pass or return individual elements instead, like 'xs[0]'",
      node.span,
    );
  }
  context.functions.set(node.name, {
    node,
    paramTypes: node.params.map((p) =>
      typeForAnnotation(p.annotation.pointers, p.annotation.name, p.annotation.array),
    ),
    ret:
      node.ret === undefined
        ? undefined
        : typeForAnnotation(node.ret.pointers, node.ret.name, node.ret.array),
  });
  return Ok(undefined);
}

/**
 * Visits every statement in a sequence for function declarations.
 * @param context - The checking context collecting signatures.
 * @param body - The statements to walk.
 * @returns Success or the first duplicate-declaration diagnostic.
 */
function visitStatements(
  context: CheckContext,
  body: readonly StatementNode[],
): Result<void, Diagnostic> {
  for (const node of body) {
    const visited = visit(context, node);
    if (!visited.ok) return visited;
  }
  return Ok(undefined);
}

/**
 * Walks a structural node's children looking for function declarations, since
 * names are collected globally before any checking. Every other statement kind
 * is handled by visitChildren.
 * @param context - The checking context collecting signatures.
 * @param node - The node to walk.
 * @returns Success or the first duplicate-declaration diagnostic.
 */
function visit(context: CheckContext, node: StatementNode | ProgramNode): Result<void, Diagnostic> {
  switch (node.kind) {
    case "functionDecl": {
      const declared = declareFunction(context, node);
      return declared.ok ? visit(context, node.body) : declared;
    }
    case "block":
    case "program":
      return visitStatements(context, node.body);
    case "if": {
      const consequent = visit(context, node.consequent);
      return !consequent.ok || node.alternate === undefined
        ? consequent
        : visit(context, node.alternate);
    }
    case "while":
      return visit(context, node.body);
    case "match":
      return visitStatements(
        context,
        node.arms.map((arm) => arm.body),
      );
    case "variableDecl":
      return visit(context, node.init);
    default:
      return visitChildren(context, node);
  }
}

/**
 * Visits the children of every non-structural statement, so declarations hide
 * inside values and expressions are still found.
 * @param context - The checking context collecting signatures.
 * @param node - The node to walk.
 * @returns Success or the first duplicate-declaration diagnostic.
 */
function visitChildren(context: CheckContext, node: StatementNode): Result<void, Diagnostic> {
  switch (node.kind) {
    case "assign":
    case "compoundAssign":
    case "derefAssign":
    case "indexAssign":
      return visit(context, node.value);
    case "index": {
      const target = visit(context, node.target);
      return target.ok ? visit(context, node.index) : target;
    }
    case "arrayLiteral":
      return visitStatements(context, node.elements);
    case "call":
      return visitStatements(context, node.args);
    case "binary": {
      const left = visit(context, node.left);
      return left.ok ? visit(context, node.right) : left;
    }
    case "unary":
    case "deref":
    case "isType":
      return visit(context, node.operand);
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
  return visit(context, program);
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
  const outerBudget = context.budget;
  const restore = (): void => {
    context.current = outerCurrent;
    context.scope = outerScope;
    context.fnDepth--;
    context.budget = outerBudget;
  };
  // A lowering chain descends through one body per linked function, so it
  // runs against the dedicated chain budget rather than expression nesting.
  context.budget = context.callBudget;
  context.current = entry;
  // The body sees its parameters and the flat function namespace only: a
  // recursive call re-enters this same region, so there is no single outer
  // scope whose names a body could resolve to.
  context.scope = { names: new Map(), locals: [...paramLocals] };
  context.fnDepth++;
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
  if (type.kind === "array") {
    restore();
    return failCoded(
      "type.arrayUnsupported",
      `Function '${sig.node.name}' cannot return an array`,
      "a function's result crosses the call boundary as a scalar or reference, which arrays are not yet",
      "return one element of the array instead, like 'xs[0]'",
      sig.node.body.span,
    );
  }
  if (sig.ret === undefined && !hasInferred(type)) sig.ret = type;
  if (type.kind === "ref" && origin !== "caller") {
    restore();
    return failCoded(
      "type.referenceEscape",
      `Function '${sig.node.name}' cannot return a reference into its own scope`,
      "a reference created inside the call points at storage that ends when the call returns",
      "return a reference received from a caller, or a scalar value",
      sig.node.body.span,
    );
  }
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
 * Checks one call site: the callee must be declared, arity must match, every
 * argument adopts its parameter's demanded width like a 'let' initializer, and
 * control flows into the callee's lowered region and back out on return.
 * @param context - The checking context.
 * @param node - The call expression.
 * @param core - The core checker callbacks.
 * @returns The call's result value or a diagnostic.
 */
export function checkCall(context: CheckContext, node: CallNode, core: LiteralCore): Checked {
  const sig = context.functions.get(node.callee);
  if (sig === undefined) {
    return failCoded(
      "type.undefinedFunction",
      `Undefined function '${node.callee}'`,
      "no 'fn' declaration of that name exists anywhere in the program",
      `declare it as 'fn ${node.callee}(...) : Type => expr'`,
      node.span,
    );
  }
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
  const lowered = lowerFunction(context, sig, core);
  if (!lowered.ok) return Err(lowered.error);

  for (const [index, arg] of node.args.entries()) {
    const checked = checkAssigned(
      core,
      context,
      arg,
      sig.paramTypes[index]!,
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
  return ret.kind === "ref"
    ? Ok({ type: ret, temp: sig.resultLocal!, origin: "caller" })
    : Ok({ type: ret });
}
