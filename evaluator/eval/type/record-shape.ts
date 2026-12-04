import { declaredOf, type TypeAnnotation } from "../../ast/annotation";
import type { EnumDeclaration, Operand } from "../../ast/ast";
import { isNum } from "../../ast/atoms";
import { isArray, isDefinition, isEnumeration, isScalarValue, isStruct, lookup, type Definition, type Env, type StructValue, type Value } from "../runtime/env";

/**
 * Reports whether a record has the fields that a struct declares: the same names, each holding a value of its declared type.
 * An enum or struct field matches only the declaration that the struct's own scope names for it.
 * @param record The record, as a bare this gives it.
 * @param definition The struct declaration, with the blocks it was declared in.
 * @returns True if the record matches the struct's shape.
 */
export function matchesShape(record: StructValue, definition: Definition): boolean {
  if (record.fields.size !== definition.fields.length) return false;
  return definition.fields.every((field) => {
    const value = record.fields.get(field.name);
    return value !== undefined && matchesAnnotation(value, field.annotation, definition.scope);
  });
}

/**
 * Reports whether a held value has the type that an annotation names: an array of that many scalars, a number, a boolean, an enum
 * declaration, or a struct declaration, each resolved in the struct's scope.
 * @param value The held value.
 * @param annotation The field's annotated type.
 * @param scope The blocks enclosing the struct's declaration.
 * @returns True if the value has the annotated type.
 */
function matchesAnnotation(value: Value, annotation: TypeAnnotation, scope: Env): boolean {
  if (annotation.length !== undefined) {
    return isArray(value) && value.elements.length === annotation.length && value.elements.every((element) => isScalarValue(element) && matchesScalar(element, annotation.name));
  }
  if (declaredOf(annotation.name) !== undefined) return isScalarValue(value) && matchesScalar(value, annotation.name);

  const named = lookup(scope, annotation.name)?.value;
  if (named !== undefined && isEnumeration(named)) return matchesVariant(value, named.declaration);
  if (named !== undefined && isDefinition(named)) return isStruct(value) && value.declaration === named.declaration;
  return false;
}

/**
 * Reports whether a scalar has the number type or Bool that a name gives.
 * @param value The scalar.
 * @param name The number type or Bool from the annotation.
 * @returns True if the scalar has that type.
 */
function matchesScalar(value: Operand, name: string): boolean {
  if (typeof value === "boolean") return name === "Bool";
  return isNum(value) && value.type === name;
}

/**
 * Reports whether a held value is a variant of the enum declaration that a field names.
 * @param value The held value.
 * @param declaration The enum declaration that the field's type name resolves to.
 * @returns True if the value is a variant of that declaration.
 */
function matchesVariant(value: Value, declaration: EnumDeclaration): boolean {
  return isScalarValue(value) && typeof value !== "boolean" && !isNum(value) && value.declaration === declaration;
}
