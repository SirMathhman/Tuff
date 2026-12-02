import type { Err } from "./result.ts";

/** A position in the source with a message. */
export interface SourceError {
  position: number;
  message: string;
}
/** Source text that is not a valid Tuff expression. */
export interface InvalidSourceError extends SourceError {
  kind: "invalid-source";
}
/** A division whose divisor is zero. */
export interface DivisionByZeroError extends SourceError {
  kind: "division-by-zero";
}
/** A value outside the safe integer range. */
export interface OverflowError extends SourceError {
  kind: "overflow";
}
/** A structured interpretation failure. */
export type TuffError = InvalidSourceError | DivisionByZeroError | OverflowError;

/** Wraps a TuffError in a failed Result. */
export function fail(error: TuffError): Err<TuffError> {
  return { ok: false, error };
}

/** Builds an invalid-source failure. */
export function invalidSource(position: number, message: string): Err<TuffError> {
  return fail({ kind: "invalid-source", position, message });
}

/** Builds an overflow failure. */
export function overflow(position: number): Err<TuffError> {
  return fail({ kind: "overflow", position, message: "Result is outside the safe integer range." });
}
