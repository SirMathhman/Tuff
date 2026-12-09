import { Err, Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { DeclarationAnnotation, LambdaNode } from "../../parser/ast.ts";
import { newBlock, newLocal, type CheckContext, type LambdaScopeFrame } from "../core/context.ts";
import { failCoded, type Checked } from "../core/shared.ts";
import { resolveAnnotationType } from "../core/annotations.ts";
import { rejectAnnotationConditions } from "../proofs/ranges.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import { expandAliasAnnotation, fnType, hasInferred, type Type } from "../core/types.ts";
import { rejectBoundaryResult } from "./functions.ts";

/**
 * Resolves one signature annotation of a lambda — a parameter or the result —
 * through the alias registry, in the type-parameter window the lambda stands
 * in, and rejects an unsound condition exactly as a named function's does.
 * @param context - The checking context.
 * @param annotation - The written annotation.
 * @param span - Where the lambda is written, for diagnostics.
 * @returns The resolved type or a diagnostic.
 */
function resolveLambdaAnnotation(
  context: CheckContext,
  annotation: DeclarationAnnotation,
  span: SourceSpan,
): Result<Type, Diagnostic> {
  const expanded = expandAliasAnnotation(context.declarations.aliases, annotation);
  const resolved = resolveAnnotationType(context, expanded, span);
  if (!resolved.ok) return resolved;
  return rejectAnnotationConditions(expanded) ?? resolved;
}

/**
 * Checks an anonymous function: '(params) [: ret] => body'. The parameters and
 * the optional result annotation resolve in the position's window, so an
 * enclosing function's type parameters name too. The body checks against the
 * demanded result with the lambda's parameter scope on the chain, so the names
 * around the lambda resolve: a read captures the binding's value — recorded
 * for the strategies to copy at creation — and a write or borrow of a captured
 * name is refused where it happens.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The lambda node.
 * @returns The lambda's function type, or a diagnostic.
 */
export function checkLambda(core: LiteralCore, context: CheckContext, node: LambdaNode): Checked {
  const paramTypes: Type[] = [];
  for (const param of node.params) {
    const resolved = resolveLambdaAnnotation(context, param.annotation, node.span);
    if (!resolved.ok) return resolved;
    paramTypes.push(resolved.value);
  }
  let ret: Type | undefined;
  if (node.ret !== undefined) {
    const resolved = resolveLambdaAnnotation(context, node.ret, node.span);
    if (!resolved.ok) return resolved;
    ret = resolved.value;
  }

  // The body's scope: parameters over the position's chain, so surrounding
  // names resolve. The body's instructions land in a scratch block no edge
  // from the main graph reaches: the body runs once per call, which the flow
  // graph does not model — exactly as a call through a stored function value
  // is not modeled — and its borrow rules never apply.
  const paramLocals = node.params.map((param) => newLocal(context, param.name));
  const frame: LambdaScopeFrame = {
    scope: { names: new Map(), locals: [...paramLocals], parent: context.scope },
    node,
    captures: new Set(),
  };
  const outerScope = context.scope;
  const outerCurrent = context.current;
  const outerLoops = context.position.loops;
  const outerValuePosition = context.position.valuePosition;
  const outerFacts = context.position.facts;
  context.current = newBlock(context);
  context.scope = frame.scope;
  context.position.lambdaScopes.push(frame);
  // A body's 'break' and 'continue' target only loops inside that body, so
  // the position's enclosing loops are hidden while the body checks. The body
  // starts on a copy of the standing facts — they bound the values the
  // captures took when the body was written — and its own facts die here:
  // they were proven per call and prove nothing outside it.
  context.position.loops = [];
  context.position.valuePosition = false;
  context.position.facts = new Set(outerFacts);
  node.params.forEach((param, index) => {
    frame.scope.names.set(param.name, {
      local: paramLocals[index]!,
      type: paramTypes[index]!,
      mutable: false,
    });
  });

  const body =
    ret === undefined
      ? core.checkNode(context, node.body)
      : checkAssigned(core, context, node.body, ret, "Body of the lambda");
  const restore = (): void => {
    context.scope = outerScope;
    context.current = outerCurrent;
    context.position.loops = outerLoops;
    context.position.valuePosition = outerValuePosition;
    context.position.facts = outerFacts;
    context.position.lambdaScopes.pop();
  };
  if (!body.ok) {
    restore();
    return body;
  }
  restore();

  // A result carrying storage into the lambda's own scope dangles once the
  // call returns, exactly as a named function's result must not.
  const rejected = rejectBoundaryResult("a lambda", node.span, body.value.type, body.value.origin);
  if (!rejected.ok) return Err(rejected.error);
  const resultType = ret ?? body.value.type;
  if (ret === undefined && hasInferred(resultType)) {
    return failCoded(
      "type.returnTypeUnknown",
      "Cannot infer the return type of the lambda",
      "no part of its body pins down a type, so every path depends on calls that are themselves unresolved",
      "write ': Type' after the parameter list, or anchor the body with a value of fixed type",
      node.span,
    );
  }
  // The strategies copy these names' bindings when the value is created.
  context.lambdaCaptures.set(node, [...frame.captures]);
  return Ok({ type: fnType(paramTypes, resultType) });
}
