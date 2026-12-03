import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { TypeAnnotation } from "../../ast/annotation";
import type { Expr } from "../../ast/ast";
import { contains, fits, isNumType, rangeOf } from "../../ast/numeric";
import { annotatedOutOfRange, annotationMismatch } from "../errors";
import { lookupDefinition, type ArrayType, type Scopes, type Type, type ValueType } from "../scope";
import { plainInteger } from "./integer";
import { arrayOfStruct, unknownType } from "../collection/errors";

/**
 * Gives the scalar type that a type name stands for: Bool is boolean, a number type is itself, and any other name is not a scalar.
 * @param name The name written in an annotation.
 * @returns The scalar type, or undefined if the name is not a scalar type.
 */
function scalarNamed(name: string): ValueType | undefined {
  if (name === "Bool") return "boolean";
  return isNumType(name) ? name : undefined;
}

/**
 * Resolves the type written in an annotation: a scalar, an array of scalars, or a declared struct.
 * @param annotation The annotation.
 * @param scopes The enclosing blocks, which hold the struct declarations.
 * @returns Ok with the type, or Err if the name is not a declared type or an array would hold structs.
 */
export function resolveAnnotation(annotation: TypeAnnotation, scopes: Scopes): Result<Type, TuffError> {
  const scalar = scalarNamed(annotation.name);

  if (scalar === undefined) {
    const struct = lookupDefinition(scopes, annotation.name);
    if (struct === undefined) return unknownType(annotation.name, annotation.position);
    if (annotation.length !== undefined) return arrayOfStruct(annotation.name, annotation.position);
    return { ok: true, value: struct };
  }
  if (annotation.length === undefined) return { ok: true, value: scalar };

  const array: ArrayType = { kind: "array", element: scalar, length: annotation.length };
  return { ok: true, value: array };
}

/**
 * Reports whether a value of one scalar type may be declared with an annotated scalar type, before any run-time conversion.
 * The types must be equal, or both numbers with the annotated range holding the value's range; an Int adopts any number type.
 * @param annotated The annotated type.
 * @param found The type of the value.
 * @returns True if the declaration is allowed.
 */
export function accepts(annotated: ValueType, found: ValueType): boolean {
  if (annotated === found) return true;
  if (annotated === "boolean" || found === "boolean") return false;
  return found === "Int" || contains(annotated, found);
}

/**
 * Checks one scalar value against a scalar type: a plain integer literal must fit it, and any other value must be accepted by it.
 * @param name The name being declared, for the message.
 * @param annotated The annotated type.
 * @param value The value expression.
 * @param found The type of the value.
 * @param position Zero-based source index of the declaration.
 * @returns Ok with the annotated type, or Err describing the failure.
 */
export function fitScalar(name: string, annotated: ValueType, value: Expr, found: ValueType, position: number): Result<ValueType, TuffError> {
  const plain = plainInteger(value);

  if (plain !== undefined && annotated !== "boolean" && !fits(annotated, plain)) {
    const range = rangeOf(annotated);
    return annotatedOutOfRange(position, plain, annotated, range.min, range.max);
  }
  if (accepts(annotated, found)) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found, position);
}
