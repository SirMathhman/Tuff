import { Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { VariableDeclNode } from "../../parser/ast.ts";
import { emit, newLocal, type CheckContext } from "../core/context.ts";
import { fail, type Checked, type RefOrigin } from "../core/shared.ts";
import { UNIT, conditionOf, conditioned, type Type } from "../core/types.ts";
import { checkArrayInitializer } from "../expressions/arrays.ts";
import { checkAssigned, type LiteralCore } from "../expressions/literals.ts";
import { checkTupleInitializer } from "../expressions/tuples.ts";
import { constantValue } from "../proofs/constants.ts";
import { rejectRefinedType } from "../proofs/ranges.ts";
import { resolveAnnotationType } from "./structs.ts";

/**
 * Resolves the type a declaration demands of its initializer, if any.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @returns The demanded type, carrying any written condition, or a diagnostic.
 */
function demandedType(
  context: CheckContext,
  node: VariableDeclNode,
): Result<Type | undefined, Diagnostic> {
  if (node.annotation !== undefined) {
    const resolved = resolveAnnotationType(context, node.annotation, node.span);
    if (!resolved.ok) return resolved;
    const { refinement } = node.annotation;
    return (
      rejectRefinedType(refinement, resolved.value) ?? Ok(conditioned(resolved.value, refinement))
    );
  }
  if (node.init.kind !== "arrayLiteral") return Ok(undefined);
  // The pre-pass recorded a later annotated declaration reading through this
  // array, so the literal adopts the demanded element width like an
  // annotation would; its length still comes from the element count.
  const element = context.declarations.arrayDemands.get(node.init);
  const length = node.init.elements.length;
  return Ok(element && { kind: "array", element, length });
}

/**
 * Checks an initializer against the demanded type.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @param target - The demanded type, if any.
 * @param core - The core checker callbacks.
 * @returns The initializer's value or a diagnostic.
 */
function checkInitializer(
  context: CheckContext,
  node: VariableDeclNode,
  target: Type | undefined,
  core: LiteralCore,
): Checked {
  const { init } = node;
  const role = `Initializer of '${node.name}'`;
  if (target === undefined) return core.checkNode(context, init);
  if (target.kind === "array" && init.kind === "arrayLiteral") {
    return checkArrayInitializer(core, context, init, target, role);
  }
  if (target.kind === "tuple" && init.kind === "tupleLiteral") {
    return checkTupleInitializer(core, context, init, target, role);
  }
  return checkAssigned(core, context, init, target, role);
}

/**
 * Checks a variable declaration. Redeclaring a name shadows it. An annotation
 * after ':' is the demanded type: unsuffixed literals and arithmetic adopt its
 * width, and every other initializer must have exactly that type.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @param core - The core checker callbacks.
 * @returns No value, or a diagnostic.
 */
export function checkDeclaration(
  context: CheckContext,
  node: VariableDeclNode,
  core: LiteralCore,
): Checked {
  const target = demandedType(context, node);
  if (!target.ok) return target;
  const init = checkInitializer(context, node, target.value, core);
  if (!init.ok) return init;
  const { temp } = init.value;
  // A conditioned annotation is the variable's type; the initializer's is bare.
  const type = target.value && conditionOf(target.value) ? target.value : init.value.type;
  if (type.kind === "unit") {
    return fail(
      `Variable '${node.name}' is initialized with no value`,
      "a block or if used as a value must end in an expression without ';'",
      "remove the ';' after the final expression",
      node.init.span,
    );
  }
  const local = newLocal(context, node.name);
  const origin: RefOrigin | undefined =
    type.kind === "ref" || type.kind === "slice"
      ? (init.value.origin ?? (context.position.fnDepth > 0 ? "local" : "caller"))
      : undefined;
  // An immutable variable can never be reassigned, so a constant initializer
  // stays constant and later reads can fold through it.
  const constant = node.mutable ? undefined : constantValue(context, node.init);
  context.scope.names.set(node.name, {
    local,
    type,
    mutable: node.mutable,
    ...(origin === undefined ? {} : { origin }),
    ...(constant === undefined ? {} : { constant }),
  });
  context.scope.locals.push(local);
  emit(context, { kind: "store", dest: { local, derefs: 0 }, src: temp, span: node.span });
  return Ok({ type: UNIT });
}
