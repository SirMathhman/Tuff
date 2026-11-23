/**
 * A successful result carrying a value.
 */
export interface Ok<T> {
  /** Discriminant: always true for a successful result. */
  ok: true;
  /** The value produced by the computation. */
  value: T;
}

/**
 * A failed result carrying an error.
 */
export interface Err<E> {
  /** Discriminant: always false for a failed result. */
  ok: false;
  /** The error describing why the computation failed. */
  error: E;
}

/**
 * The outcome of a computation: either an Ok value or an Err error.
 */
export type Result<T, E> = Ok<T> | Err<E>;

/**
 * Where in the token list an error occurred.
 */
export interface ErrorWhere {
  /** Index of the token in the token list, or -1 when no token is the cause (text then names the module). */
  index: number;
  /** Text of the token, or the empty string at the end of the input. */
  text: string;
  /** The module the token belongs to, set when the error comes from a module passed to interpretTuffModules. */
  module?: string;
}

/**
 * Fields shared by every Tuff error.
 */
export interface TuffErrorDetails {
  /** Why the input is an error. */
  why: string;
  /** Where the cause of the error is. */
  where: ErrorWhere;
  /** How the user can fix the error. */
  fix: string;
}

/**
 * A token appears where the grammar does not allow it.
 */
export interface InvalidTerm extends TuffErrorDetails {
  /** The error kind. */
  kind: "InvalidTerm";
}

/**
 * A number literal is larger than the largest safe integer.
 */
export interface TermTooLarge extends TuffErrorDetails {
  /** The error kind. */
  kind: "TermTooLarge";
}

/**
 * An intermediate or final value leaves the safe integer range.
 */
export interface ResultTooLarge extends TuffErrorDetails {
  /** The error kind. */
  kind: "ResultTooLarge";
}

/**
 * Calls are nested deeper than the evaluator allows, which only a recursive function can cause.
 */
export interface CallTooDeep extends TuffErrorDetails {
  /** The error kind. */
  kind: "CallTooDeep";
}

/**
 * Groups are nested deeper than the parser allows.
 */
export interface NestingTooDeep extends TuffErrorDetails {
  /** The error kind. */
  kind: "NestingTooDeep";
}

/**
 * A name is referenced but no let statement declares it.
 */
export interface UndefinedName extends TuffErrorDetails {
  /** The error kind. */
  kind: "UndefinedName";
}

/**
 * A name declared without mut is the target of an assignment.
 */
export interface ImmutableAssignment extends TuffErrorDetails {
  /** The error kind. */
  kind: "ImmutableAssignment";
}

/**
 * A value of one type is used where another type is required.
 */
export interface TypeMismatch extends TuffErrorDetails {
  /** The error kind. */
  kind: "TypeMismatch";
}

/**
 * The entry name given to interpretTuffModules is not a key of the module sources.
 */
export interface UndefinedModule extends TuffErrorDetails {
  /** The error kind. */
  kind: "UndefinedModule";
}

/**
 * Any error that interpretTuff can return.
 */
/**
 * An array index is negative or past the end of the array.
 */
export interface IndexOutOfRange extends TuffErrorDetails {
  /** The error kind. */
  kind: "IndexOutOfRange";
}

/**
 * A whole array was used by name after it had already been moved.
 */
export interface UseAfterMove extends TuffErrorDetails {
  /** The error kind. */
  kind: "UseAfterMove";
}

/**
 * A return statement outside any function body, which has no function to leave.
 */
export interface ReturnOutsideFunction extends TuffErrorDetails {
  /** The error kind. */
  kind: "ReturnOutsideFunction";
}

/**
 * An array literal has no elements, so its element type cannot be checked.
 */
export interface EmptyArrayLiteral extends TuffErrorDetails {
  /** The error kind. */
  kind: "EmptyArrayLiteral";
}

/**
 * A reference would outlive the name it points to.
 */
export interface ReferenceEscapes extends TuffErrorDetails {
  /** The error kind. */
  kind: "ReferenceEscapes";
}

/**
 * The divisor of a division is zero.
 */
export interface DivisionByZero extends TuffErrorDetails {
  /** The error kind. */
  kind: "DivisionByZero";
}

/**
 * A bitwise operand or shift amount is outside its allowed range.
 */
export interface BitwiseOutOfRange extends TuffErrorDetails {
  /** The error kind. */
  kind: "BitwiseOutOfRange";
}

/**
 * A U64 value is outside 0 to 2^64-1.
 */
export interface U64OutOfRange extends TuffErrorDetails {
  /** The error kind. */
  kind: "U64OutOfRange";
}

/**
 * A struct constructor names a struct that was not declared.
 */
export interface UndefinedStruct extends TuffErrorDetails {
  /** The error kind. */
  kind: "UndefinedStruct";
}

/**
 * A struct constructor leaves out a field the struct declares.
 */
export interface MissingField extends TuffErrorDetails {
  /** The error kind. */
  kind: "MissingField";
}

/**
 * A record has no field with the name that was read or assigned.
 */
export interface UndefinedField extends TuffErrorDetails {
  /** The error kind. */
  kind: "UndefinedField";
}

/**
 * A value of a sized integer type other than U64 is outside that type's range.
 */
export interface IntegerOutOfRange extends TuffErrorDetails {
  /** The error kind. */
  kind: "IntegerOutOfRange";
}

export type TuffError =
  | InvalidTerm
  | TermTooLarge
  | ResultTooLarge
  | NestingTooDeep
  | CallTooDeep
  | UndefinedName
  | ImmutableAssignment
  | TypeMismatch
  | IndexOutOfRange
  | UseAfterMove
  | EmptyArrayLiteral
  | DivisionByZero
  | BitwiseOutOfRange
  | ReferenceEscapes
  | U64OutOfRange
  | IntegerOutOfRange
  | UndefinedField
  | UndefinedStruct
  | MissingField
  | ReturnOutsideFunction
  | UndefinedModule;

function describeWhere(where: ErrorWhere): string {
  if (where.index < 0) {
    return `the module ${JSON.stringify(where.text)}`;
  }

  const place = where.text === ""
    ? "the end of the input"
    : `${JSON.stringify(where.text)} at index ${where.index}`;

  return where.module === undefined ? place : `${place} in module ${JSON.stringify(where.module)}`;
}

/**
 * Renders an error as a multi-line message.
 * @param error - The error to render.
 * @returns The kind, why, where, and fix, one per line.
 */
export function describeError(error: TuffError): string {
  return `${error.kind}: ${error.why}\n  Where: ${describeWhere(error.where)}\n  Fix: ${error.fix}`;
}

/**
 * Wraps a value in a successful result.
 * @param value - The value to wrap.
 * @returns An Ok result holding the value.
 */
export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

/**
 * Wraps an error in a failed result.
 * @param error - The error to wrap.
 * @returns An Err result holding the error.
 */
export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}
