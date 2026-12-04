import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { AssignPlaceStatement, FieldExpr, IndexExpr, Operand } from "../../ast/ast";
import { type ArrayElement, type ArrayValue, type Env, type Evaluate, isFunction, isScalarValue, type Stored } from "../runtime/env";
import { defect, exportRead, moduleOfRead, structOf } from "./aggregate";
import { arrayOf, holdsFunctions, slotOf, storedScalar } from "./array";

/**
 * Evaluates a field read, `base.name`, which must hold a scalar: an array or struct field is not a single value.
 * @param expr The field read.
 * @param env The blocks being evaluated.
 * @returns Ok with the field's value, or Err if the field is not a scalar.
 */
export function fieldRead(expr: FieldExpr, env: Env): Result<Operand, TuffError> {
  const module = moduleOfRead(expr, env);
  if (module !== undefined) return exportRead(expr, module);

  const holder = structOf(expr.base, expr.position, env);
  if (!holder.ok) return holder;

  const value = holder.value.fields.get(expr.name);

  if (value === undefined || !isScalarValue(value)) {
    return defect(expr.position, `The field "${expr.name}" does not hold a single value.`, "Read the field's own fields, or one of its elements.");
  }
  return { ok: true, value };
}

/**
 * Stores a scalar in a field of a struct held by a name or field chain, converting it to the field's type.
 * @param statement The assignment.
 * @param target The field assigned.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the assigned scalar.
 * @param evaluateStored Evaluates an assigned function value.
 * @returns Ok when the field is stored, or Err describing the failure.
 */
function assignField(statement: AssignPlaceStatement, target: FieldExpr, env: Env, evaluate: Evaluate, evaluateStored: Stored): Result<null, TuffError> {
  const holder = structOf(target.base, statement.position, env);
  if (!holder.ok) return holder;

  const current = holder.value.fields.get(target.name);

  if (current !== undefined && isFunction(current)) {
    const fn = evaluateStored(statement.value);
    if (!fn.ok) return fn;
    holder.value.fields.set(target.name, fn.value);
    return { ok: true, value: null };
  }

  const value = evaluate(statement.value);
  if (!value.ok) return value;

  if (current === undefined || !isScalarValue(current)) {
    return defect(statement.position, `The field "${target.name}" does not hold a single value.`, "Check the struct declaration.");
  }
  const stored = storedScalar(current, value.value, statement.position);
  if (!stored.ok) return stored;
  holder.value.fields.set(target.name, stored.value);
  return { ok: true, value: null };
}

/**
 * Stores a scalar in an element of an array held by a name or field chain, converting it to the element's type.
 * @param statement The assignment.
 * @param target The element written.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the index and the assigned value.
 * @param evaluateStored Evaluates the assigned value when the array holds functions.
 * @returns Ok when the element is stored, or Err if the index is outside the array.
 */
function assignElement(statement: AssignPlaceStatement, target: IndexExpr, env: Env, evaluate: Evaluate, evaluateStored: Stored): Result<null, TuffError> {
  const array = arrayOf(target.base, statement.position, env);
  if (!array.ok) return array;
  const index = evaluate(target.index);
  if (!index.ok) return index;
  if (holdsFunctions(array.value)) return assignFunctionElement(statement, array.value, index.value, evaluateStored);

  const value = evaluate(statement.value);
  if (!value.ok) return value;

  const slot = slotOf(array.value, index.value, statement.position);
  if (!slot.ok) return slot;
  const current = array.value.elements[slot.value];
  if (current === undefined || !isScalarValue(current)) return defect(statement.position, "The element does not hold a single value.", "Check the array's declaration.");

  const stored = storedScalar(current, value.value, statement.position);
  if (!stored.ok) return stored;
  array.value.elements[slot.value] = stored.value;
  return { ok: true, value: null };
}

/**
 * Stores a function value in an element of an array of functions, such as `arr[i] = add;`.
 * @param statement The assignment.
 * @param array The array written.
 * @param index The index's value.
 * @param stored Evaluates the assigned function value.
 * @returns Ok when the element is stored, or Err if the index is outside the array.
 */
function assignFunctionElement(statement: AssignPlaceStatement, array: ArrayValue, index: Operand, stored: Stored): Result<null, TuffError> {
  const slot = slotOf(array, index, statement.position);
  if (!slot.ok) return slot;
  const value = stored(statement.value);
  if (!value.ok) return value;
  array.elements[slot.value] = value.value as ArrayElement;
  return { ok: true, value: null };
}

/**
 * Runs an assignment to a field or an element, `place = value;`. The validator has checked that the place is mutable.
 * @param statement The assignment.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the indexes and the assigned scalar.
 * @param evaluateStored Evaluates an assigned function value.
 * @returns Ok when the place is stored, or Err describing the failure.
 */
export function assignPlace(statement: AssignPlaceStatement, env: Env, evaluate: Evaluate, evaluateStored: Stored): Result<null, TuffError> {
  const target = statement.target;
  if (target.kind === "field") return assignField(statement, target, env, evaluate, evaluateStored);
  return assignElement(statement, target, env, evaluate, evaluateStored);
}
