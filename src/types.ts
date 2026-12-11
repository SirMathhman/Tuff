type ErrorKind = "compile" | "runtime" | "type";

/** A structured Tuff error: what happened, what caused it, why it is an error, and how to fix it. */
export interface Error {
  kind: ErrorKind;

  // What the error is
  message: string;

  // Where or what caused the error
  context: string;

  // Why its an error
  purpose: string;

  // How do we fix it?
  fix: string;
}

/** The success branch of a Result: the computation succeeded with a value. */
export interface Ok<T> {
  isOk: true;
  value: T;
}

/** The failure branch of a Result: the computation failed with an error. */
export interface Err<X> {
  isOk: false;
  error: X;
}

/** The Ok | Err monad; every fallible function returns one. */
export type Result<T, X> = Ok<T> | Err<X>;

/**
 * Wraps a value in the success branch.
 * @param value - the successful value
 * @returns the success Result
 */
export function ok<T>(value: T): Result<T, Error> {
  return {
    isOk: true,
    value: value,
  };
}

/**
 * Wraps an error in the failure branch.
 * @param error - the error that occurred
 * @returns the failure Result
 */
export function err(error: Error): Result<never, Error> {
  return {
    isOk: false,
    error: error,
  };
}