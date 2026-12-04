import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { ArrayExpr, Expr } from "../../ast/ast";
import { commonType } from "../../ast/numeric";
import { enumArray } from "../base/enum-errors";
import { emptyArray, indexNotNumber, indexOutOfRange, mixedArray, noSharedType } from "../base/errors";
import { mixedFunctionArray } from "../function/value-errors";
import { scalarType } from "../base/collection-errors";
import { type CheckExpr, type CheckTyped, type Scopes } from "../base/scope";
import { isEnumType, isFunctionType, sameType, type ArrayType, type FunctionType, type ScalarType, type Type } from "../types/type-model";
import { literalNumber } from "../types/integer";
import { kindOf } from "../types/describe";

/**
 * Checks an index against an array's length: it must be a number, and a literal index must lie within the array.
 * @param index The index expression.
 * @param length The array's length.
 * @param position Zero-based source index of the indexed place.
 * @param scopes The enclosing blocks.
 * @param check Checks the index expression.
 * @returns Ok if the index is valid, or Err describing the failure.
 */
export function checkIndex(index: Expr, length: number, position: number, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const found = check(index, scopes);
  if (!found.ok) return found;
  if (found.value === "boolean" || isEnumType(found.value)) return indexNotNumber(position);

  const literal = literalNumber(index);

  if (literal !== undefined && (literal.value < 0 || literal.value >= length)) {
    return indexOutOfRange(position, literal.value, length);
  }
  return { ok: true, value: null };
}

/**
 * Finds the type that two elements of an array literal give together: an Int adopts the other number's type, and two numbers
 * widen to a shared type.
 * @param current The type so far, or undefined before the first element.
 * @param found The next element's type.
 * @param position Zero-based source index of the array literal.
 * @returns Ok with the combined element type, or Err if the elements cannot share a type.
 */
function elementType(current: ScalarType | undefined, found: ScalarType, position: number): Result<ScalarType, TuffError> {
  if (current === undefined) return { ok: true, value: found };
  if (kindOf(current) !== kindOf(found)) return mixedArray(position);
  if (current === "boolean" || found === "boolean") return { ok: true, value: "boolean" };

  const shared = commonType(current, found);
  if (shared === undefined) return noSharedType(current, found, position, "[");
  return { ok: true, value: shared };
}

/**
 * Gives the element type that a function element joins, which must be a function of the same type as the elements so far.
 * @param current The element type so far, or undefined before the first element.
 * @param found The next element's type.
 * @param position Zero-based source index of the array literal.
 * @returns Ok with the function type, or Err if the element is not a function of that type.
 */
function functionElement(current: ScalarType | FunctionType | undefined, found: Type, position: number): Result<FunctionType, TuffError> {
  if (!isFunctionType(found)) return mixedArray(position);
  if (current === undefined || sameType(current, found)) return { ok: true, value: found };
  return mixedFunctionArray(position);
}

/**
 * Gives the element type that the next element of an array literal joins: a function of the same type, or a number or boolean.
 * @param current The element type so far, or undefined before the first element.
 * @param found The next element's type.
 * @param position Zero-based source index of the array literal.
 * @returns Ok with the combined element type, or Err if the element cannot join the array.
 */
function nextElement(current: ScalarType | FunctionType | undefined, found: Type, position: number): Result<ScalarType | FunctionType, TuffError> {
  if (isFunctionType(found) || (current !== undefined && isFunctionType(current))) return functionElement(current, found, position);
  const scalar = scalarType(found, position);
  if (!scalar.ok) return scalar;
  if (isEnumType(scalar.value)) return enumArray(position);
  return elementType(current, scalar.value, position);
}

/**
 * Infers the type of an array literal from its elements: all booleans, all numbers, or all functions of one function type.
 * @param expr The array literal.
 * @param scopes The enclosing blocks.
 * @param typed Gives the full type of each element, which may be a function.
 * @returns Ok with the array type, or Err describing the first failure.
 */
export function inferredArray(expr: ArrayExpr, scopes: Scopes, typed: CheckTyped): Result<ArrayType, TuffError> {
  let element: ScalarType | FunctionType | undefined;

  for (const item of expr.elements) {
    const found = typed(item, scopes);
    if (!found.ok) return found;
    const next = nextElement(element, found.value, expr.position);
    if (!next.ok) return next;
    element = next.value;
  }
  if (element === undefined) return emptyArray(expr.position);
  return { ok: true, value: { kind: "array", element, length: expr.elements.length } };
}
