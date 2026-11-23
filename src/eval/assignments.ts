import { coerceLike, fitCell } from "./operators/promote.ts";
import { type AssignStatement, type Expr, type FieldAssignStatement } from "../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../errors.ts";
import { structTableOf, lookup, acceptsValue, expectedName, findCell, type EvalRule } from "./bindings.ts";
import { type Scope, type Value, typeName, escapes, asNumber, sameType, isRecord, isReference } from "./values.ts";
import { typeMismatchAt, referenceEscapesAt, undefinedNameAt, immutableAssignmentAt, indexOutOfRangeAt, useAfterMoveAt, fieldNotFoundAt, immutableFieldAt } from "../error-builders.ts";

/**
 * Runs a plain assignment to a mut binding, name = value;.
 * @param statement - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The scope the assignment leaves behind, or the first error.
 */
export function assign(
  statement: AssignStatement,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const target = lookup(statement.name, scope);

  if (target === undefined) {
    return undefinedNameAt(statement.where);
  }

  if (!target.mutable) {
    return immutableAssignmentAt(statement.where);
  }

  const value = evaluateRule(statement.value, scope);

  if (!value.ok) {
    return value;
  }

  const fitted = fitCell(value.value, target.cell, statement.where);

  if (!fitted.ok) {
    return fitted;
  }

  if (!acceptsValue(target.cell, fitted.value)) {
    return typeMismatchAt(
      statement.where,
      expectedName(target.cell),
      typeName(fitted.value),
    );
  }

  if (escapes(fitted.value, target)) {
    return referenceEscapesAt(statement.where);
  }

  target.cell.value = fitted.value;
  target.cell.moved = false;

  return ok(scope);
}

// The position of an element: a number inside an array of the given length.
/**
 * The position of an element: a number inside an array of the given length.
 * @param index - The index expression.
 * @param length - The number of elements in the array.
 * @param where - The token that indexes the array.
 * @param scope - The scope to evaluate the index in.
 * @param evaluateRule - The expression rule used for the index.
 * @returns The position, or an IndexOutOfRange error.
 */
export function resolveSlot(
  index: Expr,
  length: number,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<number, TuffError> {
  const position = evaluateRule(index, scope);

  if (!position.ok) {
    return position;
  }

  const slot = asNumber(position.value, where);

  if (!slot.ok) {
    return slot;
  }

  if (slot.value < 0 || slot.value >= length) {
    return indexOutOfRangeAt(where, slot.value, length);
  }

  return ok(slot.value);
}

/**
 * Runs an element assignment, name[index] = value;.
 * @param name - The value to use.
 * @param index - The value to use.
 * @param value - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The scope the assignment leaves behind, or the first error.
 */
export function assignElement(
  name: string,
  index: Expr,
  value: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const target = lookup(name, scope);

  if (target === undefined) {
    return undefinedNameAt(where);
  }

  if (!target.mutable) {
    return immutableAssignmentAt(where);
  }

  if (target.cell.moved) {
    return useAfterMoveAt(where);
  }

  const array = target.cell.value;

  if (!Array.isArray(array)) {
    return typeMismatchAt(where, "an array", typeName(array));
  }

  const slot = resolveSlot(index, array.length, where, scope, evaluateRule);

  if (!slot.ok) {
    return slot;
  }

  const replacement = evaluateRule(value, scope);

  if (!replacement.ok) {
    return replacement;
  }

  const fitted = coerceLike(replacement.value, array[slot.value], where);

  if (!fitted.ok) {
    return fitted;
  }

  const current = array[slot.value];

  if (current !== undefined && !sameType(current, fitted.value)) {
    return typeMismatchAt(
      where,
      typeName(current),
      typeName(fitted.value),
    );
  }

  if (escapes(fitted.value, target)) {
    return referenceEscapesAt(where);
  }

  array[slot.value] = fitted.value;

  return ok(scope);
}

// pt.x = value; replaces the record in its mut binding with a copy that has the new field value.
/**
 * Runs a field assignment, name.field = value;, which replaces the record in its mut binding.
 * @param statement - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The scope the assignment leaves behind, or the first error.
 */
export function assignField(
  statement: FieldAssignStatement,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const holder = lookup(statement.name, scope);

  if (holder === undefined) {
    return undefinedNameAt(statement.where);
  }

  if (!holder.mutable) {
    return immutableAssignmentAt(statement.where);
  }

  const cell = findCell(statement.name, statement.where, scope);

  if (!cell.ok) {
    return cell;
  }

  const record = cell.value.value;

  if (!isRecord(record)) {
    return typeMismatchAt(statement.where, "a record", typeName(record));
  }

  const old = record.fields.get(statement.field);

  if (old === undefined) {
    return fieldNotFoundAt(statement.where, statement.field, [
      ...record.fields.keys(),
    ]);
  }

  const declared =
    record.struct === undefined
      ? undefined
      : structTableOf(scope)
          .get(record.struct)
          ?.fields.find((field) => field.name === statement.field);

  if (declared === undefined || !declared.mutable) {
    return immutableFieldAt(statement.where, statement.field, record.struct);
  }

  const replacement = evaluateRule(statement.value, scope);

  if (!replacement.ok) {
    return replacement;
  }

  const fitted = coerceLike(replacement.value, old.value, statement.where);

  if (!fitted.ok) {
    return fitted;
  }

  if (!sameType(old.value, fitted.value)) {
    return typeMismatchAt(
      statement.where,
      typeName(old.value),
      typeName(fitted.value),
    );
  }

  if (escapes(fitted.value, holder)) {
    return referenceEscapesAt(statement.where);
  }

  // The field's cell may be shared with a binding that was moved, so the write clears moved, as a whole-name assignment does.
  old.value = fitted.value;
  old.moved = false;

  return ok(scope);
}

// *name = value; writes through a mutable reference held by name.
/**
 * Runs a write through a mutable reference, *name = value;.
 * @param name - The value to use.
 * @param value - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The scope the assignment leaves behind, or the first error.
 */
export function assignThroughReference(
  name: string,
  value: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Scope | undefined, TuffError> {
  const holder = lookup(name, scope);

  if (holder === undefined) {
    return undefinedNameAt(where);
  }

  if (!isReference(holder.cell.value)) {
    return typeMismatchAt(where, "a reference", typeName(holder.cell.value));
  }

  const reference = holder.cell.value;

  if (!reference.mutable) {
    return immutableAssignmentAt({ index: where.index, text: name });
  }

  const replacement = evaluateRule(value, scope);

  if (!replacement.ok) {
    return replacement;
  }

  const fitted = fitCell(replacement.value, reference.target.cell, where);

  if (!fitted.ok) {
    return fitted;
  }

  const target = reference.target;

  if (!acceptsValue(target.cell, fitted.value)) {
    return typeMismatchAt(
      where,
      expectedName(target.cell),
      typeName(fitted.value),
    );
  }

  if (escapes(fitted.value, target)) {
    return referenceEscapesAt(where);
  }

  target.cell.value = fitted.value;
  target.cell.moved = false;

  return ok(scope);
}
