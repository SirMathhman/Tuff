type ErrorKind = "compile" | "runtime" | "type";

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

export interface Ok<T> {
  isOk: true;
  value: T;
}

export interface Err<X> {
  isOk: false;
  error: X;
}

export type Result<T, X> = Ok<T> | Err<X>;

export function ok<T>(value: T): Result<T, Error> {
  return {
    isOk: true,
    value: value,
  };
}

export function err(error: Error): Result<never, Error> {
  return {
    isOk: false,
    error: error,
  };
}