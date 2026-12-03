import type { TypeAnnotation } from "../ast/annotation.ts";
import type { FieldDeclaration, Operand } from "../ast/ast.ts";
import { isNum } from "../ast/atoms.ts";
import { isArray, isScalarValue, isStruct, type StructValue, type Value } from "./runtime/env.ts";

/**
 * Reports whether a record has the fields that a struct declares: the same names, each holding a value of its declared type.
 * @param record The record, as a bare this gives it.
 * @param fields The struct's fields as declared.
 * @returns True if the record matches the struct's shape.
 */
export function matchesShape(record: StructValue, fields: FieldDeclaration[]): boolean {
  if (record.fields.size !== fields.length) return false;
  return fields.every((field) => {
    const value = record.fields.get(field.name);
    return value !== undefined && matchesAnnotation(value, field.annotation);
  });
}

/**
 * Reports whether a held value has the type that an annotation names: an array of that many elements, a struct of that name, or a scalar.
 * @param value The held value.
 * @param annotation The field's annotated type.
 * @returns True if the value has the annotated type.
 */
function matchesAnnotation(value: Value, annotation: TypeAnnotation): boolean {
  if (annotation.length !== undefined) {
    return isArray(value) && value.elements.length === annotation.length && value.elements.every((element) => matchesScalar(element, annotation.name));
  }
  if (isStruct(value)) return value.name === annotation.name;
  return isScalarValue(value) && matchesScalar(value, annotation.name);
}

/**
 * Reports whether a scalar has the type a name gives: Bool for a boolean, a number type for a number, or an enum for a variant.
 * @param value The scalar.
 * @param name The type name from the annotation.
 * @returns True if the scalar has that type.
 */
function matchesScalar(value: Operand, name: string): boolean {
  if (typeof value === "boolean") return name === "Bool";
  if (isNum(value)) return value.type === name;
  return value.enum === name;
}
