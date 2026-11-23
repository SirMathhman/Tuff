import {
  ok,
  type ErrorWhere,
  type Result,
  type TuffError,
} from "../errors.ts";
import {
  type Expr,
} from "../ast.ts";
import {
  type Scope,
  type Value,
  isReference,
  typeName,
} from "./values.ts";
import { lookup } from "./bindings.ts";
import { immutableAssignmentAt, typeMismatchAt, useAfterMoveAt } from "../error-builders.ts";
import { isStatementFunction } from "./values.ts";
import { type EvalRule } from "./bindings.ts";
import { functionReference } from "./calls.ts";

// Each element must have the type of the first element, so an array has one element type.
// Runs check on the value of an indexed or field-read expression, or returns the error that reading it gave.
// The value of an indexed or field-read expression. A name is read without moving it.
// Indexing does not move the array. A nested array is copied on read, so the copy can be changed independently.
// A record literal evaluates its fields in order. A field may not hold a reference that would outlive its target.
// Reading a field copies any array in it, so the copy can change without touching the record.
// pt.x = value; replaces the record in its mut binding with a copy that has the new field value.

/**
 * Evaluates a borrow, &name or &mut name, of a declared binding or of a declared function.
 * @param name - The value to use.
 * @param mutable - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateRef(
  name: string,
  mutable: boolean,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Value, TuffError> {
  const found = lookup(name, scope);

  if (found === undefined) {
    return functionReference(name, mutable, where, scope);
  }

  if (isStatementFunction(found.cell.value)) {
    return typeMismatchAt(where, "a binding", "a function declared among statements");
  }

  if (mutable && !found.mutable) {
    return immutableAssignmentAt({ index: where.index, text: name });
  }

  return ok({ kind: "reference", target: found, mutable });
}

/**
 * Reads through a reference, *r, copying the value it points to.
 * @param operand - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateDeref(
  operand: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const inner = evaluateRule(operand, scope);

  if (!inner.ok) {
    return inner;
  }

  if (!isReference(inner.value)) {
    return typeMismatchAt(where, "a reference", typeName(inner.value));
  }

  const target = inner.value.target;

  if (target.cell.moved) {
    return useAfterMoveAt({ index: where.index, text: target.name });
  }

  const value = target.cell.value;

  return ok(Array.isArray(value) ? [...value] : value);
}
