import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { Expr, LetStatement } from "../../ast/ast";
import { contains, fits, rangeOf } from "../../ast/numeric";
import { checkValue } from "../collection/array";
import { annotatedOutOfRange, annotationMismatch, arrayLengthMismatch, emptyArray } from "../errors";
import { plainInteger } from "./integer";
import { isArrayType, valueTypeOf, type ArrayType, type CheckExpr, type Scopes, type Type, type ValueType } from "../scope";

/**
 * Reports whether a value of one type may be declared with an annotated type, before any run-time conversion. The types
 * must be equal, or both numbers with the annotated range holding the value's range; an Int adopts any number type.
 * @param annotated The annotated type.
 * @param found The type of the value.
 * @returns True if the declaration is allowed.
 */
function accepts(annotated: ValueType, found: ValueType): boolean {
  if (annotated === found) return true;
  if (annotated === "boolean" || found === "boolean") return false;
  return found === "Int" || contains(annotated, found);
}

/**
 * Checks one scalar value against a scalar annotation: a plain integer literal must fit it, and any other value must be
 * accepted by it.
 * @param name The declared name.
 * @param annotated The annotated type.
 * @param value The value expression.
 * @param found The type of the value.
 * @param position Zero-based source index of the declaration.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
function fitDeclared(name: string, annotated: ValueType, value: Expr, found: ValueType, position: number): Result<ValueType, TuffError> {
  const plain = plainInteger(value);

  if (plain !== undefined && annotated !== "boolean" && !fits(annotated, plain)) {
    const range = rangeOf(annotated);
    return annotatedOutOfRange(position, plain, annotated, range.min, range.max);
  }
  if (accepts(annotated, found)) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found, position);
}

/**
 * Checks a declaration whose annotation is an array type. A literal must have exactly the annotated length, and each element
 * must fit the element type; any other array value must have the same length and an accepted element type.
 * @param statement The let statement.
 * @param annotated The annotated array type.
 * @param value The declared value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
function annotatedArray(statement: LetStatement, annotated: ArrayType, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (annotated.length === 0) return emptyArray(statement.position);

  if (value.kind === "array") {
    if (value.elements.length !== annotated.length) {
      return arrayLengthMismatch(statement.name, annotated.length, value.elements.length, statement.position);
    }

    for (const element of value.elements) {
      const found = check(element, scopes);
      if (!found.ok) return found;
      const fitted = fitDeclared(statement.name, annotated.element, element, found.value, statement.position);
      if (!fitted.ok) return fitted;
    }
    return { ok: true, value: annotated };
  }

  const found = checkValue(value, scopes, check);
  if (!found.ok) return found;

  if (isArrayType(found.value) && found.value.length === annotated.length && accepts(annotated.element, found.value.element)) {
    return { ok: true, value: annotated };
  }
  return annotationMismatch(statement.name, annotated, found.value, statement.position);
}

/**
 * Finds the type a let declaration gives its name: the annotated type when there is one, otherwise the value's own type.
 * @param statement The let statement.
 * @param value The declared value, which is not a reference.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the name's type, or Err if the value does not fit the annotation.
 */
export function declaredType(statement: LetStatement, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const annotation = statement.annotation;
  if (annotation === undefined) return checkValue(value, scopes, check);

  if (annotation.length !== undefined) {
    return annotatedArray(statement, { kind: "array", element: valueTypeOf(annotation.type), length: annotation.length }, value, scopes, check);
  }
  const found = check(value, scopes);
  if (!found.ok) return found;
  return fitDeclared(statement.name, valueTypeOf(annotation.type), value, found.value, statement.position);
}
