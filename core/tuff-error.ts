import type { Err } from "./result.ts";

/** The four parts every error states: what it is, what caused it, why it occurred, and how to fix it. */
export interface ErrorParts {
  /** What the error is, in one sentence. */
  message: string;
  /** The construct, token or value that caused the error. */
  context: string;
  /** Why it occurred, in one sentence. */
  why: string;
  /** How to fix it, as one imperative sentence. */
  fix: string;
}
/** A position in the source with the four parts of an error. */
export interface SourceError extends ErrorParts {
  /** Zero-based index of the offending character in the source. */
  position: number;
}
/** Source text that is not a valid Tuff expression. */
export interface InvalidSourceError extends SourceError {
  /** Discriminant for invalid source text. */
  kind: "invalid-source";
}
/** A division whose divisor is zero. */
export interface DivisionByZeroError extends SourceError {
  /** Discriminant for division by zero. */
  kind: "division-by-zero";
}
/** A value outside the safe integer range. */
export interface OverflowError extends SourceError {
  /** Discriminant for values outside the safe integer range. */
  kind: "overflow";
}
/** An index outside an array's length, found when the program runs. */
export interface OutOfBoundsError extends SourceError {
  /** Discriminant for indexes outside an array. */
  kind: "out-of-bounds";
}
/** A state that validation should have ruled out, so the interpreter itself is wrong, not the source. */
export interface InternalError extends SourceError {
  /** Discriminant for interpreter defects. */
  kind: "internal";
}
/** A failure in the modules given to interpretTuffModules, such as a missing entry. It has no source position, because it is not in the source. */
export interface ModuleError extends ErrorParts {
  /** Discriminant for module failures. */
  kind: "module";
}
/** A structured interpretation failure. */
export type TuffError = InvalidSourceError | DivisionByZeroError | OverflowError | OutOfBoundsError | InternalError | ModuleError;

/**
 * Wraps a TuffError in a failed Result.
 * @param error The error to wrap.
 * @returns A failed Result holding the error.
 */
export function fail(error: TuffError): Err<TuffError> {
  return { ok: false, error };
}

/**
 * Builds an invalid-source failure.
 * @param position Zero-based source index of the problem.
 * @param parts The four parts of the error.
 * @returns A failed Result describing the invalid source.
 */
export function invalidSource(position: number, parts: ErrorParts): Err<TuffError> {
  return fail({ kind: "invalid-source", position, ...parts });
}

/**
 * Builds an internal failure for a state that validation should have ruled out.
 * @param position Zero-based source index of the node that reached the state.
 * @param parts The four parts of the error.
 * @returns A failed Result describing the interpreter defect.
 */
export function internalError(position: number, parts: ErrorParts): Err<TuffError> {
  return fail({ kind: "internal", position, ...parts });
}

/**
 * Builds an overflow failure.
 * @param position Zero-based source index of the overflowing value.
 * @param subject What overflowed, such as the operation with its operands.
 * @returns A failed Result describing the overflow.
 */
export function overflow(position: number, subject: string): Err<TuffError> {
  return fail({
    kind: "overflow",
    position,
    message: `${subject} is outside the safe integer range (-(2^53 - 1) to 2^53 - 1).`,
    context: subject,
    why: "JavaScript numbers hold integers exactly only within that range, so a larger result would be wrong.",
    fix: "Use smaller numbers, or split the calculation so every intermediate result stays in that range.",
  });
}

/**
 * Builds a failure for an index outside an array's length.
 * @param position Zero-based source index of the index expression.
 * @param index The index that was used.
 * @param length The array's length.
 * @returns A failed Result describing the index.
 */
export function outOfBounds(position: number, index: number, length: number): Err<TuffError> {
  return fail({ kind: "out-of-bounds", position, ...outOfBoundsParts(position, index, length) });
}

/**
 * Builds the four parts of an index outside an array's length, shared by the run-time and the static index errors.
 * @param position Zero-based source index of the index expression.
 * @param index The index that was used.
 * @param length The array's length.
 * @returns The message, context, why and fix of the error.
 */
export function outOfBoundsParts(position: number, index: number, length: number): ErrorParts {
  return {
    message: `The index ${index} is outside the array, which holds ${length} elements, numbered 0 to ${length - 1}.`,
    context: `the index at position ${position}`,
    why: "An array element is read or written only at an index from 0 up to one less than its length.",
    fix: `Use an index from 0 to ${length - 1}, or check the index before using it.`,
  };
}

/**
 * Builds a division-by-zero failure.
 * @param position Zero-based source index of the division operator.
 * @returns A failed Result describing the zero divisor.
 */
export function divisionByZero(position: number): Err<TuffError> {
  return fail({
    kind: "division-by-zero",
    position,
    message: "The divisor is zero, and division by zero is undefined.",
    context: `the "/" operator at position ${position} with a divisor of 0`,
    why: "A quotient needs a non-zero divisor, because no number multiplied by zero gives a non-zero dividend.",
    fix: "Change the divisor to a non-zero number.",
  });
}

/**
 * Builds an overflow failure for a value outside the range of its numeric type.
 * @param position Zero-based source index of the operation that produced the value.
 * @param subject The value or operation, for the message.
 * @param type The type whose range was exceeded.
 * @param min The smallest value the type holds.
 * @param max The largest value the type holds.
 * @returns A failed Result describing the out-of-range value.
 */
export function outOfRange(position: number, subject: string, type: string, min: number, max: number): Err<TuffError> {
  return fail({
    kind: "overflow",
    position,
    message: `${subject} is outside the range of ${type}, which holds ${min} to ${max}.`,
    context: `the ${type} at position ${position}`,
    why: `A ${type} holds only the values from ${min} to ${max}, so a value outside that range cannot be stored in it.`,
    fix: `Keep the value between ${min} and ${max}, or use a wider type.`,
  });
}
