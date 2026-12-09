import { Err, Ok, type Result } from "../../result.ts";
import { combine, known, satisfies, unmetRefinement, variableRange } from "../proofs/ranges.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  AssignNode,
  CompoundAssignNode,
  DerefAssignNode,
  DerefNode,
} from "../../parser/ast.ts";
import { emit, lookup, lookupClassified } from "../core/context.ts";
import type { CheckContext, Range, VariableInfo } from "../core/context.ts";
import { fail, type Checked, type PlaceValue } from "../core/shared.ts";
import { UNIT, bare, conditionsOf, isFloatScalar, isNumeric, typeName } from "../core/types.ts";
import { checkAssigned, type LiteralCore } from "./literals.ts";
import { rejectUnprovenStringLength } from "../proofs/constants.ts";
import {
  forget,
  forgetWritten,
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
  const found = lookupClassified(context, name, span);
  if (!found.ok) return Err(found.error);
  const { info, captured } = found.value;
  // The lambda holds a read-only copy of the captured value taken at creation;
  // writing it would change the copy every call shares.
  if (captured) {
    return fail(
      `Cannot assign to captured variable '${name}'`,
      "the lambda holds a copy of its value taken when the function was created, and writing it would change the copy every call shares",
      `assign '${name}' outside the lambda, or pass the new value in as a parameter`,
      span,
    );
  }
  if (!info.mutable) {
    return fail(
      `Cannot assign to immutable variable '${name}'`,
      "it was declared without 'mut'",
      `declare it as 'let mut ${name}'`,
      span,
    );
  }
  return Ok(info);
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
  // A '*Str[N]' binding re-proves its length on every write: the fact names
  // the binding, so a direct assignment is the one write path it covers.
  if (target.value.strLength !== undefined) {
    const unproven = rejectUnprovenStringLength(
      context,
      node.value,
      target.value.strLength,
      `Value assigned to '${node.name}'`,
    );
    if (unproven !== undefined) return unproven;
  }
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
 * @param carried - The range the assigned value carries.
 * @returns The diagnostic, or undefined when the result is proven.
 */
function rejectRefinedUpdate(
  context: CheckContext,
  variable: VariableInfo,
  node: CompoundAssignNode,
  carried: Range | undefined,
): Result<never, Diagnostic> | undefined {
  const { type } = variable;
  const conditions = conditionsOf(type);
  if (conditions.length === 0) return undefined;
  const { operator, value } = node;
  const refined = { value, type, role: "The result of this assignment" };
  const left = variableRange(context, variable);
  const right = known(context, value, carried);
  if (operator === "/" || operator === "%" || !left || !right) return unmetRefinement(refined);
  const result = combine(operator, left, right);
  const proven = conditions.every((condition) => satisfies(result, condition));
  return proven ? undefined : unmetRefinement(refined);
}

/**
 * Checks a compound assignment to a variable or through a reference. A float
 * place's division records its site as a runtime fact for both execution
 * strategies, since a truncating quotient would diverge between them.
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
  // A float place's division keeps its fraction: record the site for both
  // execution strategies, since runtime values carry no types.
  if (operator === "/" && isFloatScalar(checked.value.type)) context.floatDivision.add(node);
  // The divisor is proven after the value, whose evaluation may undo a guard.
  if (operator === "/" || operator === "%") {
    const unproven = rejectUnprovenDivisor(context, operator, value, span, checked.value.range);
    if (unproven !== undefined) return unproven;
  }
  if (operator !== "%") {
    // Only a variable can be named by a guard, so other places are never proven.
    // The proof runs at the place's real width: a float place has no range to
    // leave, and an integer place is held to its own width, never an assumed I32.
    const type = variable?.ok ? variable.value.type : checked.value.type;
    // The target is read once the value is evaluated, under the guards left standing.
    const leftRange = variable?.ok ? variableRange(context, variable.value) : undefined;
    const rightRange = checked.value.range;
    const operation = { left: target, right: value, leftRange, rightRange, type, span };
    const unproven =
      operator === "/"
        ? rejectQuotientOverflow(context, operation)
        : rejectUnprovenOverflow(context, { ...operation, op: operator });
    if (unproven !== undefined) return unproven;
  }
  if (variable?.ok) {
    const unmet = rejectRefinedUpdate(context, variable.value, node, checked.value.range);
    if (unmet) return unmet;
    forget(context, variable.value);
  } else if (conditionsOf(checked.value.type).length > 0) {
    // Nothing tracks what a field, element or referent holds beyond its condition.
    const role = "The result of this assignment";
    return unmetRefinement({ value, type: checked.value.type, role });
  }
  return Ok({ type: UNIT });
}

/**
 * Checks the target and value of a compound assignment.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The compound assignment.
 * @returns The written place's type, or a diagnostic.
 */
function checkCompoundTarget(
  core: LiteralCore,
  context: CheckContext,
  node: CompoundAssignNode,
): Checked {
  const { target, span } = node;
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
  if (target.kind === "deref") forgetWritten(context, node.value);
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
  const value = checkAssigned(
    core,
    context,
    node.value,
    bare(type),
    `Right side of '${node.operator}='`,
  );
  if (!value.ok) return value;
  emit(context, { kind: "access", place, write: true, span });
  return Ok({ type, range: value.value.range });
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
  // The value runs first, so the target is proven without what the value writes.
  forgetWritten(context, node.value);
  const target = writableDeref(core, context, node.target);
  if (!target.ok) return target;
  const { place, type } = target.value;
  const value = checkAssigned(core, context, node.value, type, "Value stored through a reference");
  if (!value.ok) return value;
  emit(context, { kind: "store", dest: place, src: value.value.temp, span: node.span });
  return Ok({ type: UNIT });
}
