import { type Result } from "../../../core/result";
import { invalidSource, outOfBoundsParts, type TuffError } from "../../../core/tuff-error";
import type { NumType } from "../../ast/numeric";
import { type Type, type ValueType } from "../types/type-model";
import { kindOf, typeName } from "../types/describe";

/**
 * Reports an operand whose kind does not match what its operator requires.
 * @param found The type of the operand.
 * @param required The kind the operator requires: "number" for any number type.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns A failed Result naming the mismatch.
 */
export function typeMismatch(found: ValueType, required: "boolean" | "number", position: number, op: string): Result<never, TuffError> {
  if (required === "number") {
    return invalidSource(position, {
      message: `"${op}" needs numbers, but one of its operands is a ${kindOf(found)}.`,
      context: `the "${op}" operator at position ${position}`,
      why: "Arithmetic operators work only on numbers, and a boolean does not convert to one.",
      fix: "Use a number here, or combine booleans with && and ||.",
    });
  }
  return invalidSource(position, {
    message: `"${op}" needs booleans, but one of its operands is a ${kindOf(found)}.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Logical operators work only on booleans, and a number does not convert to one.",
    fix: "Compare the number with == or != to get a boolean, such as x != 0.",
  });
}

/**
 * Reports two number types that no type can hold together, so an operation between them has no result type.
 * @param left The left operand's type.
 * @param right The right operand's type.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns A failed Result naming the pair.
 */
export function noSharedType(left: NumType, right: NumType, position: number, op: string): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${op}" cannot combine a ${typeName(left)} and a ${typeName(right)}, because no number type holds both.`,
    context: `the "${op}" operator at position ${position}`,
    why: "The result of an operation has a type whose range holds both operands, and no type holds the ranges of these two.",
    fix: "Use operands of the same type, or of types that share a wider one, such as U8 and I8, which combine to I16.",
  });
}

/**
 * Reports a negation of a boolean, which has no negative value.
 * @param position Zero-based source index of the minus sign.
 * @returns A failed Result describing the error.
 */
export function negatedBoolean(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: '"-" needs a number, but its operand is a boolean.',
    context: `the "-" at position ${position}`,
    why: "Negation works only on numbers, and a boolean has no negative value.",
    fix: "Remove the minus, or negate a number.",
  });
}

/**
 * Reports a plain integer that a declaration's annotation cannot hold, such as 300 under U8.
 * @param position Zero-based source index of the declaration.
 * @param value The integer's value.
 * @param type The annotated type.
 * @param min The smallest value the type holds.
 * @param max The largest value the type holds.
 * @returns A failed Result describing the value.
 */
export function annotatedOutOfRange(position: number, value: number, type: NumType, min: number, max: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The value ${value} is outside the range of ${type}, which holds ${min} to ${max}.`,
    context: `the declaration at position ${position}`,
    why: `The declared type ${type} must hold the value of the declaration, from ${min} to ${max}.`,
    fix: `Write a value from ${min} to ${max}, or declare the name with a wider type.`,
  });
}

/**
 * Reports a reference declared with a type annotation, which a reference cannot have because it is not a value.
 * @param name The declared name.
 * @param position Zero-based source index of the annotation's type.
 * @returns A failed Result describing the declaration.
 */
export function annotatedReference(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is a reference, and a reference cannot have a type annotation.`,
    context: `the type annotation of "${name}" at position ${position}`,
    why: "A reference is an alias for another name, so it has no type of its own to annotate.",
    fix: "Remove the annotation, or annotate a declaration that holds a value.",
  });
}

/**
 * Reports a declaration whose value has a type that the annotation does not hold.
 * @param name The declared name.
 * @param annotated The type written after the colon.
 * @param found The type of the value.
 * @param position Zero-based source index of the declaration.
 * @returns A failed Result describing the mismatch.
 */
export function annotationMismatch(name: string, annotated: Type, found: Type, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is declared as ${typeName(annotated)}, but its value is ${typeName(found)}.`,
    context: `the declaration of "${name}" at position ${position}`,
    why: "A declaration's value must be of its annotated type, or of a number type whose range the annotated type holds.",
    fix: `Give the value the type ${typeName(annotated)}, or change the annotation to a type that holds ${typeName(found)}.`,
  });
}

/**
 * Reports an array value whose length differs from the length in the declaration's annotation.
 * @param name The declared name.
 * @param declared The length written in the annotation.
 * @param found The number of elements in the value.
 * @param position Zero-based source index of the declaration.
 * @returns A failed Result describing the mismatch.
 */
export function arrayLengthMismatch(name: string, declared: number, found: number, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is declared with ${declared} elements, but its value has ${found}.`,
    context: `the declaration of "${name}" at position ${position}`,
    why: "An array's length is fixed by its annotation, so the value must supply exactly that many elements.",
    fix: `Give the value ${declared} elements, or change the annotation's length to ${found}.`,
  });
}

/**
 * Reports an array literal with no elements, which has no element type to infer.
 * @param position Zero-based source index of the opening bracket.
 * @returns A failed Result describing the empty array.
 */
export function emptyArray(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "An array needs at least one element.",
    context: `the array literal at position ${position}`,
    why: "The element type of an array comes from its elements, so an empty array has no type to take.",
    fix: "Add an element to the array, or declare it with a type annotation such as let a : [I32; 0] = [];.",
  });
}

/**
 * Reports an array literal whose elements mix booleans with numbers.
 * @param position Zero-based source index of the opening bracket.
 * @returns A failed Result describing the mixed elements.
 */
export function mixedArray(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "The elements of an array must all be booleans, or all be numbers.",
    context: `the array literal at position ${position}`,
    why: "An array holds one element type, and a boolean does not convert to a number or the other way round.",
    fix: "Make every element a boolean, or every element a number.",
  });
}

/**
 * Reports an array used where a single value is needed, such as an operand or a condition.
 * @param position Zero-based source index of the array or name.
 * @returns A failed Result describing the misuse.
 */
export function arrayAsValue(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "An array is not a single value, so it cannot be used here.",
    context: `the array at position ${position}`,
    why: "Arrays can be declared with let, and their elements read or assigned with name[index]; no operator takes a whole array.",
    fix: "Use one element, such as a[0], or declare the array with let.",
  });
}

/**
 * Reports an index applied to a name that does not hold an array.
 * @param name The name indexed.
 * @param found The type the name holds.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the name.
 */
export function notAnArray(name: string, found: Type, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" holds a ${typeName(found)}, not an array, so it cannot be indexed.`,
    context: `the index applied to "${name}" at position ${position}`,
    why: "Only a name bound to an array has elements that an index can select.",
    fix: `Declare "${name}" as an array, such as let ${name} = [1, 2, 3];, or remove the index.`,
  });
}

/**
 * Reports an index whose value is a boolean.
 * @param position Zero-based source index of the index expression.
 * @returns A failed Result describing the index.
 */
export function indexNotNumber(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "An index must be a number, but this one is a boolean.",
    context: `the index at position ${position}`,
    why: "An array element is selected by its position, which is a number.",
    fix: "Use a number as the index, such as a[0].",
  });
}

/**
 * Reports a literal index outside an array's length, which is known before the program runs.
 * @param position Zero-based source index of the index expression.
 * @param index The index written.
 * @param length The array's length.
 * @returns A failed Result describing the index.
 */
export function indexOutOfRange(position: number, index: number, length: number): Result<never, TuffError> {
  return invalidSource(position, outOfBoundsParts(position, index, length));
}

/**
 * Reports a literal that is outside its suffix's range.
 * @param position Zero-based source index of the literal.
 * @param value The literal's value.
 * @param type The type named by the literal's suffix.
 * @param min The smallest value the type holds.
 * @param max The largest value the type holds.
 * @returns A failed Result describing the literal.
 */
export function literalOutOfRange(position: number, value: number, type: NumType, min: number, max: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The literal ${value}${type} is outside the range of ${type}, which holds ${min} to ${max}.`,
    context: `the literal at position ${position}`,
    why: `A ${type} literal must hold a value that its type can store, from ${min} to ${max}.`,
    fix: `Write a value from ${min} to ${max}, or use a wider type.`,
  });
}
