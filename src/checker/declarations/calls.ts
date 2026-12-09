import { Err, Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { CallNode } from "../../parser/ast.ts";
import { emit, link, lookup, lookupClassified, newBlock } from "../core/context.ts";
import type { CheckContext } from "../core/context.ts";
import { resolveAnnotationType } from "../core/annotations.ts";
import { fail, failCoded, type Checked } from "../core/shared.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import { INFERRED, isStringHandle, substituteType, typeName, type Type } from "../core/types.ts";
import { lowerFunction } from "./functions.ts";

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
  // The classified lookup records the callee as a capture when a lambda body
  // calls a stored function value around it: the call frame must bind it.
  const variable = lookupClassified(context, node.callee, node.span);
  if (!variable.ok) {
    return failCoded(
      "type.undefinedFunction",
      `Undefined function '${node.callee}'`,
      "no 'fn' declaration of that name exists anywhere in the program, and no variable of that name is in scope",
      `declare it as 'fn ${node.callee}(...) : Type => expr', or assign a function to '${node.callee}' first`,
      node.span,
    );
  }
  const type = variable.value.info.type;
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
