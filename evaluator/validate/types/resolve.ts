import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { SignatureAnnotation, TypeAnnotation } from "../../ast/annotation";
import type { Expr } from "../../ast/ast";
import { contains, fits, isNumType, rangeOf } from "../../ast/numeric";
import { annotatedOutOfRange, annotationMismatch } from "../base/errors";
import { referenceOnFunctionType } from "../function/value-errors";
import { enumArray } from "../base/enum-errors";
import { lookupDefinition, lookupEnum, type Scopes } from "../base/scope";
import { isEnumType, sameType, type ArrayType, type ScalarType, type Type, type ValueType } from "./type-model";
import { arrayOfStruct, unknownType } from "./errors";
import { plainInteger } from "./integer";

/**
 * Gives the scalar type that a type name stands for: Bool is boolean, a number type is itself, and any other name is not a scalar.
 * @param name The name written in an annotation.
 * @returns The scalar type, or undefined if the name is not a scalar type.
 */
function scalarNamed(name: string): ScalarType | undefined {
  if (name === "Bool") return "boolean";
  return isNumType(name) ? name : undefined;
}

/**
 * Resolves a name that is not a scalar: a declared struct, or a declared enum.
 * @param annotation The annotation.
 * @param scopes The enclosing blocks, which hold the struct and enum declarations.
 * @returns Ok with the struct or enum type, or Err if the name is not declared or an array would hold it.
 */
function declaredNamed(annotation: TypeAnnotation, scopes: Scopes): Result<Type, TuffError> {
  const struct = lookupDefinition(scopes, annotation.name);

  if (struct !== undefined) {
    if (annotation.length !== undefined) return arrayOfStruct(annotation.name, annotation.position);
    return { ok: true, value: struct };
  }

  const enumType = lookupEnum(scopes, annotation.name);
  if (enumType === undefined) return unknownType(annotation.name, annotation.position);
  if (annotation.length !== undefined) return enumArray(annotation.position);
  return { ok: true, value: enumType };
}

/**
 * Resolves a function type: each parameter type and the result type, which may be any declared value type.
 * @param annotation The annotation, which must not be a reference.
 * @param signature The parameter types and result type written.
 * @param scopes The enclosing blocks, which hold the struct and enum declarations.
 * @returns Ok with the function type, or Err if a reference is written or a part of the type is not declared.
 */
function signatureNamed(annotation: TypeAnnotation, signature: SignatureAnnotation, scopes: Scopes): Result<Type, TuffError> {
  if (annotation.reference !== undefined) return referenceOnFunctionType(annotation.position);

  const params: Type[] = [];

  for (const param of signature.params) {
    const resolved = resolveAnnotation(param, scopes);
    if (!resolved.ok) return resolved;
    params.push(resolved.value);
  }
  const result = resolveAnnotation(signature.result, scopes);
  if (!result.ok) return result;
  const fn: Type = { kind: "function-type", params, result: result.value };
  if (annotation.length === undefined) return { ok: true, value: fn };

  const array: ArrayType = { kind: "array", element: fn, length: annotation.length };
  return { ok: true, value: array };
}

/**
 * Resolves the type written in an annotation: a scalar, an array of scalars, a declared struct, or a declared enum.
 * @param annotation The annotation.
 * @param scopes The enclosing blocks, which hold the struct and enum declarations.
 * @returns Ok with the type, or Err if the name is not a declared type or an array would hold structs or enums.
 */
export function resolveAnnotation(annotation: TypeAnnotation, scopes: Scopes): Result<Type, TuffError> {
  if (annotation.signature !== undefined) return signatureNamed(annotation, annotation.signature, scopes);
  const scalar = scalarNamed(annotation.name);
  if (scalar === undefined) return declaredNamed(annotation, scopes);
  if (annotation.length === undefined) return { ok: true, value: scalar };

  const array: ArrayType = { kind: "array", element: scalar, length: annotation.length };
  return { ok: true, value: array };
}

/**
 * Reports whether a value of one scalar type may be declared with an annotated scalar type, before any run-time conversion.
 * The types must be equal, or both numbers with the annotated range holding the value's range; an Int adopts any number type.
 * Enum types are accepted only when they are the same enum.
 * @param annotated The annotated type.
 * @param found The type of the value.
 * @returns True if the declaration is allowed.
 */
export function accepts(annotated: ValueType, found: ValueType): boolean {
  if (isEnumType(annotated) || isEnumType(found)) return sameType(annotated, found);
  if (annotated === found) return true;
  if (annotated === "boolean" || found === "boolean") return false;
  return found === "Int" || contains(annotated, found);
}

/**
 * Checks that a plain integer fits a scalar type: a number type must hold it, and a boolean takes no integer.
 * @param annotated The scalar type given.
 * @param plain The integer.
 * @param position Zero-based source index of the declaration.
 * @returns Ok if the integer fits, or Err describing the out-of-range value.
 */
export function fitInteger(annotated: ValueType, plain: number, position: number): Result<null, TuffError> {
  if (isEnumType(annotated) || annotated === "boolean" || fits(annotated, plain)) return { ok: true, value: null };
  const range = rangeOf(annotated);
  return annotatedOutOfRange(position, plain, annotated, range.min, range.max);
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
  if (isEnumType(annotated) || isEnumType(found)) {
    if (sameType(annotated, found)) return { ok: true, value: annotated };
    return annotationMismatch(name, annotated, found, position);
  }
  const plain = plainInteger(value);

  if (plain !== undefined) {
    const range = fitInteger(annotated, plain, position);
    if (!range.ok) return range;
  }
  if (accepts(annotated, found)) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found, position);
}
