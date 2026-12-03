import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";

/**
 * Reports a type name that no number type, Bool, or declared struct matches.
 * @param name The name written.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the name.
 */
export function unknownType(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is not a declared type.`,
    context: `the type "${name}" at position ${position}`,
    why: "A type is a number type, Bool, or a struct declared earlier in the same block or an enclosing one.",
    fix: `Declare it with "struct ${name} { ... }" before using it, or write a number type such as I32, or Bool.`,
  });
}

/**
 * Reports an array of structs, which arrays do not support: array elements are numbers or booleans.
 * @param name The struct's name.
 * @param position Zero-based source index of the type's name.
 * @returns A failed Result describing the array type.
 */
export function arrayOfStruct(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `An array of "${name}" is not supported, because array elements must be numbers or Bool.`,
    context: `the array type of "${name}" at position ${position}`,
    why: "An array holds one element type, and the elements of an array are single values.",
    fix: `Declare the values as separate names or fields of a struct, instead of an array of ${name}.`,
  });
}

