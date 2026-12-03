import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { Expr, LetStatement, StructLiteralExpr } from "../../ast/ast";
import { annotationMismatch, arrayLengthMismatch, emptyArray } from "../errors";
import {
    isArrayType,
    isStructType,
    lookupDefinition,
    lookupStatic,
    type ArrayType,
    type CheckExpr,
    type Scopes,
    type StructType,
    type Type,
} from "../scope";
import { unknownType } from "../types/errors";
import { accepts, fitScalar, resolveAnnotation } from "../types/resolve";
import { inferredArray } from "./array";
import { duplicateField, missingFields, unknownField } from "./errors";
import { placeType } from "./place";

/**
 * Checks the value of a declaration or a struct field that is not annotated by a scalar: an array literal takes its inferred type,
 * a struct literal its struct's type, a name or field holding an array or struct gives that type, and any other expression gives
 * its scalar type.
 * @param expr The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the value's type, or Err describing the failure.
 */
export function checkValue(expr: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (expr.kind === "array") return inferredArray(expr, scopes, check);
  if (expr.kind === "structLiteral") return structLiteralType(expr, scopes, check);
  if (expr.kind === "field") return placeType(expr, scopes, check);

  if (expr.kind === "name") {
    const binding = lookupStatic(scopes, expr.name);
    if (binding?.kind === "scalar" && typeof binding.type === "object") return { ok: true, value: binding.type };
  }
  return check(expr, scopes);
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
 * @returns Ok with the annotated type, or Err describing the failure.
 */
function annotatedArray(name: string, position: number, annotated: ArrayType, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (annotated.length === 0) return emptyArray(position);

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

  const found = checkValue(value, scopes, check);
  if (!found.ok) return found;

  if (isArrayType(found.value) && found.value.length === annotated.length && accepts(annotated.element, found.value.element)) {
    return { ok: true, value: annotated };
  }
  return annotationMismatch(name, annotated, found.value, position);
}

/**
 * Checks a value against an annotated struct type: it must be a literal of that struct, or a name or field holding that struct.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The annotated struct type.
 * @param value The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
function annotatedStruct(name: string, position: number, annotated: StructType, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  const found = checkValue(value, scopes, check);
  if (!found.ok) return found;
  if (isStructType(found.value) && found.value.name === annotated.name) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found.value, position);
}

/**
 * Checks a value against a type that a declaration or a struct field gives it.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The type given.
 * @param value The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the type, or Err if the value does not fit it.
 */
export function fitValue(name: string, position: number, annotated: Type, value: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (isArrayType(annotated)) return annotatedArray(name, position, annotated, value, scopes, check);
  if (isStructType(annotated)) return annotatedStruct(name, position, annotated, value, scopes, check);

  const found = check(value, scopes);
  if (!found.ok) return found;
  return fitScalar(name, annotated, value, found.value, position);
}

/**
 * Checks a struct literal: its name must be a declared struct, and it must give every field of that struct exactly once.
 * @param expr The struct literal.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the struct's type, or Err describing the first failure.
 */
export function structLiteralType(expr: StructLiteralExpr, scopes: Scopes, check: CheckExpr): Result<StructType, TuffError> {
  const struct = lookupDefinition(scopes, expr.name);
  if (struct === undefined) return unknownType(expr.name, expr.position);

  const given = new Set<string>();

  for (const init of expr.fields) {
    const field = struct.fields.get(init.name);
    if (field === undefined) return unknownField(struct.name, init.name, init.position);
    if (given.has(init.name)) return duplicateField(struct.name, init.name, init.position);
    given.add(init.name);

    const fitted = fitValue(init.name, init.position, field.type, init.value, scopes, check);
    if (!fitted.ok) return fitted;
  }

  const missing = [...struct.fields.keys()].filter((name) => !given.has(name));
  if (missing.length > 0) return missingFields(struct.name, missing, expr.position);
  return { ok: true, value: struct };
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

  const annotated = resolveAnnotation(annotation, scopes);
  if (!annotated.ok) return annotated;
  return fitValue(statement.name, statement.position, annotated.value, value, scopes, check);
}
