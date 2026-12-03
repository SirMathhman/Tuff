import type { Err } from "./result.ts";

/** A position in the source with a message and a fix. */
export interface SourceError {
  /** Zero-based index of the offending character in the source. */
  position: number;
  /** What failed and why, in one or two sentences. */
  message: string;
  /** How to fix the source, as one imperative sentence. */
  fix: string;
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
/** A structured interpretation failure. */
export type TuffError = InvalidSourceError | DivisionByZeroError | OverflowError;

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
 * @param message What failed and why.
 * @param fix How to fix the source.
 * @returns A failed Result describing the invalid source.
 */
export function invalidSource(position: number, message: string, fix: string): Err<TuffError> {
  return fail({ kind: "invalid-source", position, message, fix });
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
    message: `${subject} is outside the safe integer range (-(2^53 - 1) to 2^53 - 1), so it cannot be represented exactly.`,
    fix: "Use smaller numbers, or split the calculation so every intermediate result stays in that range.",
  });
}
