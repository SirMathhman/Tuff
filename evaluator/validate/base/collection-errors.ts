import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import { arrayAsValue } from "./errors";
import { missingModule } from "./module-errors";
import { isArrayType, isStructType, kindOf, typeName, type ArrayType, type StructType, type Type, type ValueType } from "./scope";

/**
 * Reports a declaration of a name that the block already declares.
 * @param name The name declared twice.
 * @param position Zero-based source index of the second declaration's name.
 * @returns A failed Result describing the duplicate.
 */
export function alreadyDeclared(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" is already declared in this block.`,
    context: `the second declaration of "${name}"`,
    why: "A block binds each name once, so a second declaration would make the first one unreachable.",
    fix: "Rename one of the declarations, or remove the duplicate.",
  });
}

/**
 * Reports a name that no enclosing block declares.
 * @param name The name used.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the undeclared name.
 */
export function undeclaredName(name: string, position: number): Result<never, TuffError> {
  if (name.includes("/")) return missingModule(name, position);
  return invalidSource(position, {
    message: `Name "${name}" is not declared.`,
    context: `the name "${name}" at position ${position}`,
    why: "A name can be used only after a let declaration binds it in this block or an enclosing one.",
    fix: `Declare it with "let ${name} = ...;" in this block or an enclosing one before using it.`,
  });
}

/**
 * Reports a field or element reached through a name that holds a reference, which has no fields or elements of its own.
 * @param name The name holding the reference.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the reference.
 */
export function referenceAsPlace(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" holds a reference, so its fields and elements cannot be reached through it.`,
    context: `the name "${name}" at position ${position}`,
    why: "A reference is an alias, and only the value it points at has fields and elements.",
    fix: `Read the value it points to with *${name}, or declare the value's name directly.`,
  });
}

/**
 * Reports a struct, or an array, used where a single value is needed, such as an operand or a condition.
 * @param type The array or struct type.
 * @param position Zero-based source index of the use.
 * @returns A failed Result describing the misuse.
 */
export function aggregateAsValue(type: ArrayType | StructType, position: number): Result<never, TuffError> {
  if (isStructType(type)) {
    return invalidSource(position, {
      message: `"${type.name}" is a struct, not a single value, so it cannot be used here.`,
      context: `the use of a ${type.name} at position ${position}`,
      why: "A struct groups several values under names, and no operator takes the whole struct.",
      fix: `Read one of its fields with name.field, such as the fields of ${type.name}.`,
    });
  }
  return arrayAsValue(position);
}

/**
 * Gives the scalar type of a value that may be an array or struct, reporting those as misuse.
 * @param type The type of the value.
 * @param position Zero-based source index of the use.
 * @returns Ok with the scalar type, or Err if the type is an array or a struct.
 */
export function scalarType(type: Type, position: number): Result<ValueType, TuffError> {
  if (isArrayType(type) || isStructType(type)) return aggregateAsValue(type, position);
  return { ok: true, value: type };
}

/**
 * Reports a field name that a struct declares twice.
 * @param struct The struct's name.
 * @param field The field declared twice.
 * @param position Zero-based source index of the second declaration.
 * @returns A failed Result describing the duplicate field.
 */
export function duplicateFieldDeclaration(struct: string, field: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The struct ${struct} declares the field "${field}" twice.`,
    context: `the second declaration of "${field}" in ${struct} at position ${position}`,
    why: "Each field of a struct has one name, so a second declaration would make the first one unreachable.",
    fix: `Rename one of the fields, or remove the duplicate.`,
  });
}

/**
 * Reports a struct literal that gives one field twice.
 * @param struct The struct's name.
 * @param field The field given twice.
 * @param position Zero-based source index of the second initialiser.
 * @returns A failed Result describing the duplicate initialiser.
 */
export function duplicateField(struct: string, field: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The literal of ${struct} gives the field "${field}" twice.`,
    context: `the second "${field}" in the ${struct} literal at position ${position}`,
    why: "A struct literal gives each field exactly one value, so a repeated field has no single value to store.",
    fix: `Remove one of the "${field}" fields from the literal.`,
  });
}

/**
 * Reports a struct literal that gives a name the struct does not declare.
 * @param struct The struct's name.
 * @param field The name given.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the unknown field.
 */
export function unknownField(struct: string, field: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `${struct} has no field named "${field}".`,
    context: `the field "${field}" at position ${position}`,
    why: "A struct literal and a field access name only fields that the struct declares.",
    fix: `Use one of the fields that ${struct} declares, or add "${field}" to its declaration.`,
  });
}

/**
 * Reports a struct literal that leaves out fields the struct declares.
 * @param struct The struct's name.
 * @param fields The names of the fields left out.
 * @param position Zero-based source index of the literal's name.
 * @returns A failed Result describing the missing fields.
 */
export function missingFields(struct: string, fields: string[], position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The literal of ${struct} leaves out ${fields.map((name) => `"${name}"`).join(", ")}.`,
    context: `the ${struct} literal at position ${position}`,
    why: "A struct literal gives every field of the struct, so that no field is left without a value.",
    fix: `Give each of the missing fields a value: ${fields.map((name) => `${name} : value`).join(", ")}.`,
  });
}

/**
 * Reports a field read through a value that is not a struct.
 * @param subject The value as written, such as pt or a.b.
 * @param found The type of the value.
 * @param position Zero-based source index of the dot.
 * @returns A failed Result describing the misuse.
 */
export function fieldOfNonStruct(subject: string, found: Type, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${subject}" holds a ${typeName(found)}, which has no fields.`,
    context: `the field read at position ${position}`,
    why: "A field is read only from a struct, and this value is not one.",
    fix: `Remove the field access, or declare "${subject}" as a struct.`,
  });
}

/**
 * Reports an assignment to a name that is not let mut.
 * @param name The name assigned through.
 * @param position Zero-based source index of the assignment.
 * @returns A failed Result describing the immutable name.
 */
export function immutableName(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" is immutable, so its fields and elements cannot be assigned.`,
    context: `the assignment through "${name}" at position ${position}`,
    why: "Only a let mut binding may change after its declaration, and that includes its fields and elements.",
    fix: `Declare it with "let mut ${name} = ...;" to allow the assignment.`,
  });
}

/**
 * Reports an assignment to a field that the struct does not mark mut.
 * @param struct The struct's name.
 * @param field The field assigned.
 * @param position Zero-based source index of the field's dot.
 * @returns A failed Result describing the immutable field.
 */
export function immutableField(struct: string, field: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The field "${field}" of ${struct} is immutable, so it cannot be assigned.`,
    context: `the assignment to "${field}" at position ${position}`,
    why: "A field may change only when its declaration in the struct is marked mut, and this one is not.",
    fix: `Declare the field as "mut ${field}" in the declaration of ${struct}.`,
  });
}

/**
 * Reports an assignment of a whole array or struct to a field or element, which only single values support.
 * @param subject The place assigned, such as pt.arr.
 * @param found The type of the place.
 * @param position Zero-based source index of the place.
 * @returns A failed Result describing the assignment.
 */
export function aggregateAssignment(subject: string, found: ArrayType | StructType, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${subject}" holds a ${typeName(found)}, so a whole ${kindOf(found)} cannot be assigned to it.`,
    context: `the assignment to "${subject}" at position ${position}`,
    why: "Only a single value can be assigned to a field or an element, so the aggregate's parts must be assigned one at a time.",
    fix: `Assign each field or element of "${subject}" separately.`,
  });
}


/**
 * Reports a this read of a name that the innermost block does not declare itself.
 * @param name The name read.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the read.
 */
export function notInBlock(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" is not declared in this block, so this.${name} cannot read it.`,
    context: `the read this.${name} at position ${position}`,
    why: "this reads only the names that the innermost block declares itself, not names of an enclosing block.",
    fix: `Declare "${name}" in this block with let ${name} = ...;, or read it without this.`,
  });
}
