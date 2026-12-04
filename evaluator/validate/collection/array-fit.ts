import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { Expr } from "../../ast/ast";
import { annotationMismatch, arrayLengthMismatch, emptyArray } from "../base/errors";
import { type CheckExpr, type CheckTyped, type Scopes } from "../base/scope";
import { isArrayType, isFunctionType, sameType, type ArrayType, type FunctionType, type Type } from "../types/type-model";
import { accepts, fitScalar } from "../types/resolve";

/**
 * Checks the elements of a literal against a function element type: the literal must have the annotated length, and each element
 * must be a function of exactly that type.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The annotated array type, whose element is a function type.
 * @param element The function type of each element.
 * @param elements The elements of the literal.
 * @param scopes The enclosing blocks.
 * @param typed Gives the full type of each element.
 * @returns Ok with the annotated type, or Err describing the first failure.
 */
function functionLiteral(
  name: string,
  position: number,
  annotated: ArrayType,
  element: FunctionType,
  elements: Expr[],
  scopes: Scopes,
  typed: CheckTyped,
): Result<Type, TuffError> {
  if (elements.length !== annotated.length) return arrayLengthMismatch(name, annotated.length, elements.length, position);

  for (const item of elements) {
    const found = typed(item, scopes);
    if (!found.ok) return found;
    if (!sameType(element, found.value)) return annotationMismatch(name, element, found.value, position);
  }
  return { ok: true, value: annotated };
}

/**
 * Checks a value against an annotated array type whose elements are functions. A literal's elements must each be a function of the
 * element type; any other value must be an array of the same length with that element type.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The annotated array type.
 * @param element The function type of each element.
 * @param value The value.
 * @param scopes The enclosing blocks.
 * @param typed Gives the full type of an element or value.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
function functionArray(
  name: string,
  position: number,
  annotated: ArrayType,
  element: FunctionType,
  value: Expr,
  scopes: Scopes,
  typed: CheckTyped,
): Result<Type, TuffError> {
  if (value.kind === "array") return functionLiteral(name, position, annotated, element, value.elements, scopes, typed);

  const found = typed(value, scopes);
  if (!found.ok) return found;
  if (isArrayType(found.value) && found.value.length === annotated.length && sameType(element, found.value.element)) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found.value, position);
}

/**
 * Checks an array value against an annotated array type. A literal must have exactly the annotated length, and each element must
 * fit the element type; any other array value must have the same length and an accepted element type.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The annotated array type.
 * @param value The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @param typed Gives the full type of a value, for an array of functions.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
export function fittedArray(name: string, position: number, annotated: ArrayType, value: Expr, scopes: Scopes, check: CheckExpr, typed: CheckTyped): Result<Type, TuffError> {
  if (annotated.length === 0) return emptyArray(position);
  if (isFunctionType(annotated.element)) return functionArray(name, position, annotated, annotated.element, value, scopes, typed);

  if (value.kind === "array") {
    if (value.elements.length !== annotated.length) {
      return arrayLengthMismatch(name, annotated.length, value.elements.length, position);
    }

    for (const element of value.elements) {
      const found = check(element, scopes);
      if (!found.ok) return found;
      const fitted = fitScalar(name, annotated.element, element, found.value, position);
      if (!fitted.ok) return fitted;
    }
    return { ok: true, value: annotated };
  }

  const found = typed(value, scopes);
  if (!found.ok) return found;

  if (isArrayType(found.value) && typeof found.value.element === "string" && found.value.length === annotated.length && accepts(annotated.element, found.value.element)) {
    return { ok: true, value: annotated };
  }
  return annotationMismatch(name, annotated, found.value, position);
}
