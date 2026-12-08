import { Ok, type Result } from "../../result.ts";
import {
  combine,
  rangeOf,
  rejectUnrefined,
  satisfies,
  unmetRefinement,
  variableRange,
} from "../proofs/ranges.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  AssignNode,
  CompoundAssignNode,
  DerefAssignNode,
  DerefNode,
} from "../../parser/ast.ts";
import { emit, lookup } from "../core/context.ts";
import type { CheckContext, VariableInfo } from "../core/context.ts";
import { fail, type Checked, type PlaceValue } from "../core/shared.ts";
import { DEFAULT_INTEGER, UNIT, isNumeric, typeName } from "../core/types.ts";
import { checkAssigned, type LiteralCore } from "./literals.ts";
import {
  forget,
  rejectUnprovenDivisor,
  rejectQuotientOverflow,
  rejectUnprovenOverflow,
} from "../proofs/proofs.ts";
import { checkIndexCompoundAssign } from "./arrays.ts";
import { checkTupleCompoundAssign } from "./tuples.ts";
import { checkFieldCompoundAssign } from "../declarations/structs.ts";

/**
 * Finds a directly assigned variable and checks that it is mutable.
 * @param context - The checking context.
 * @param name - The variable name.
 * @param span - The assignment.
 * @returns The variable or a diagnostic.
 */
function mutableTarget(
  context: CheckContext,
  name: string,
  span: SourceSpan,
): Result<VariableInfo, Diagnostic> {
  const found = lookup(context, name, span);
  if (!found.ok || found.value.mutable) return found;
  return fail(
    `Cannot assign to immutable variable '${name}'`,
    "it was declared without 'mut'",
    `declare it as 'let mut ${name}'`,
    span,
  );
}

/**
 * Checks a direct assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The assignment node.
 * @returns No value, or a diagnostic.
 */
export function checkAssign(core: LiteralCore, context: CheckContext, node: AssignNode): Checked {
  const target = mutableTarget(context, node.name, node.span);
  if (!target.ok) return target;
  const { local, type } = target.value;
  const value = checkAssigned(core, context, node.value, type, `Value assigned to '${node.name}'`);
  if (!value.ok) return value;
  const { refinement } = target.value;
  const role = `Value assigned to '${node.name}'`;
  const unmet =
    refinement && rejectUnrefined(context, { value: node.value, type, refinement, role });
  if (unmet) return unmet;
  forget(context, target.value);
  // A stored reference or slice decides which frame the variable points into from now on.
  if (type.kind === "ref" || type.kind === "slice")
    target.value.origin = value.value.origin ?? "local";
  const dest = { local, derefs: 0 };
  emit(context, { kind: "store", dest, src: value.value.temp, span: node.span });
  return Ok({ type: UNIT });
}

/**
 * Finds a place reached through references and checks that it may be written.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The dereference.
 * @returns The place or a diagnostic.
 */
function writableDeref(
  core: LiteralCore,
  context: CheckContext,
  node: DerefNode,
): Result<PlaceValue, Diagnostic> {
  const target = core.checkPlace(context, node);
  if (!target.ok || target.value.writable) return target;
  return fail(
    "Cannot assign through an immutable reference",
    "every reference on the path must be '&mut'",
    "create the reference with '&mut'",
    node.span,
  );
}

/**
 * Rejects a compound assignment that could leave a variable outside its
 * declared condition.
 * @param context - The checking context.
 * @param variable - The variable being updated.
 * @param node - The compound assignment.
 * @returns The diagnostic, or undefined when the result is proven.
 */
function rejectRefinedUpdate(
  context: CheckContext,
  variable: VariableInfo,
  node: CompoundAssignNode,
): Result<never, Diagnostic> | undefined {
  const { refinement, type } = variable;
  if (refinement === undefined) return undefined;
  const { operator, value } = node;
  const refined = { value, type, refinement, role: "The result of this assignment" };
  const left = variableRange(context, variable);
  const right = rangeOf(context, value, type);
  if (operator === "/" || operator === "%" || !left || !right) return unmetRefinement(refined);
  const proven = satisfies(combine(operator, left, right), refinement);
  return proven ? undefined : unmetRefinement(refined);
}

/**
 * Checks a compound assignment to a variable or through a reference.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The compound assignment.
 * @returns No value, or a diagnostic.
 */
export function checkCompoundAssign(
  core: LiteralCore,
  context: CheckContext,
  node: CompoundAssignNode,
): Checked {
  const checked = checkCompoundTarget(core, context, node);
  if (!checked.ok) return checked;
  const { operator, target, value, span } = node;
  const variable = target.kind === "variableRef" ? lookup(context, target.name, span) : undefined;
  if (operator !== "%") {
    // Only a variable can be named by a guard, so other places are never proven.
    const type = variable?.ok ? variable.value.type : DEFAULT_INTEGER;
    const operation = { left: target, right: value, type, span };
    const unproven =
      operator === "/"
        ? rejectQuotientOverflow(context, operation)
        : rejectUnprovenOverflow(context, { ...operation, op: operator });
    if (unproven !== undefined) return unproven;
  }
  if (variable?.ok) {
    const unmet = rejectRefinedUpdate(context, variable.value, node);
    if (unmet) return unmet;
    forget(context, variable.value);
  }
  return checked;
}

/**
 * Checks the target and value of a compound assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The compound assignment.
 * @returns No value, or a diagnostic.
 */
function checkCompoundTarget(
  core: LiteralCore,
  context: CheckContext,
  node: CompoundAssignNode,
): Checked {
  const { target, span } = node;
  if (node.operator === "/" || node.operator === "%") {
    const unproven = rejectUnprovenDivisor(context, node.operator, node.value, span);
    if (unproven !== undefined) return unproven;
  }
  if (target.kind === "index") {
    return checkIndexCompoundAssign(core, context, {
      target,
      operator: node.operator,
      value: node.value,
      span,
    });
  }
  if (target.kind === "fieldAccess") {
    return checkFieldCompoundAssign(core, context, {
      target,
      operator: node.operator,
      value: node.value,
      span,
    });
  }
  if (target.kind === "tupleAccess") {
    return checkTupleCompoundAssign(core, context, {
      target,
      operator: node.operator,
      value: node.value,
      span,
    });
  }
  if (target.kind === "variableRef") {
    const variable = mutableTarget(context, target.name, span);
    if (!variable.ok) return variable;
  }
  const found =
    target.kind === "deref"
      ? writableDeref(core, context, target)
      : core.checkPlace(context, target);
  if (!found.ok) return found;
  const { place, type } = found.value;
  if (!isNumeric(type)) {
    return fail(
      "Compound assignment requires numeric operands",
      `the target has type ${typeName(type)}`,
      "use it only on numbers",
      target.span,
    );
  }
  const value = checkAssigned(core, context, node.value, type, `Right side of '${node.operator}='`);
  if (!value.ok) return value;
  emit(context, { kind: "access", place, write: true, span });
  return Ok({ type: UNIT });
}

/**
 * Checks a write through a reference.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The dereference assignment.
 * @returns No value, or a diagnostic.
 */
export function checkDerefAssign(
  core: LiteralCore,
  context: CheckContext,
  node: DerefAssignNode,
): Checked {
  const target = writableDeref(core, context, node.target);
  if (!target.ok) return target;
  const { place, type } = target.value;
  const value = checkAssigned(core, context, node.value, type, "Value stored through a reference");
  if (!value.ok) return value;
  emit(context, { kind: "store", dest: place, src: value.value.temp, span: node.span });
  return Ok({ type: UNIT });
}
