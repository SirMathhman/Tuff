import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";

/**
 * Reports a function name or function-typed value used where a single number, boolean or enum value is needed.
 * @param name The name as written.
 * @param position Zero-based source index of the name.
 * @returns A failed Result describing the misuse.
 */
export function functionAsScalar(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" is a function, not a single value, so it cannot be used here.`,
    context: `the use of "${name}" at position ${position}`,
    why: "A function is a value of a function type, and no operator takes a whole function.",
    fix: `Call it with ${name}(...), or hold it in a name declared with a function type, such as let f : (I32) => I32 = ${name};.`,
  });
}

/**
 * Reports a value of a function type used where a single number, boolean or enum value is needed.
 * @param position Zero-based source index of the use.
 * @returns A failed Result describing the misuse.
 */
export function functionTypeAsValue(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "A function value is not a single number, boolean or enum value, so it cannot be used here.",
    context: `the use of a function value at position ${position}`,
    why: "A function value is called with parentheses, and no operator takes it.",
    fix: "Call the function with parentheses, such as f(3, 4), or hold it in a name declared with a function type.",
  });
}

/**
 * Reports a reference written on a function type, which a function value cannot be.
 * @param position Zero-based source index of the function type.
 * @returns A failed Result describing the reference.
 */
export function referenceOnFunctionType(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "A function type cannot be a reference, since a function value is not borrowed with & or &mut.",
    context: `the function type at position ${position} written after "&"`,
    why: "A reference aliases a binding that holds a value, and a function is held as a value of its own.",
    fix: "Remove the & and write the function type by itself, such as (I32, I32) => I32.",
  });
}

/**
 * Reports a function whose parameter or result is a reference, which it cannot be used as a function value.
 * @param name The function's name.
 * @param position Zero-based source index of the function's name.
 * @returns A failed Result describing the function.
 */
export function referenceSignature(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${name}" takes or returns a reference, so it cannot be used as a function value.`,
    context: `the use of "${name}" at position ${position} as a value`,
    why: "A function type lists only value parameters and a value result, so a function with a reference in its signature has no function type.",
    fix: `Call "${name}" directly, or change its parameters and result to values.`,
  });
}

/**
 * Reports an array literal whose elements are not all functions of one function type.
 * @param position Zero-based source index of the array literal.
 * @returns A failed Result describing the mix.
 */
export function mixedFunctionArray(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: "The elements of an array of functions must all have one function type.",
    context: `the array literal at position ${position}`,
    why: "An array holds one element type, so every function in it must take the same parameter types and give the same result.",
    fix: "Make every element a function with the same parameter types and result type, or make every element a number.",
  });
}
