/**
 * A successful result carrying a value.
 *
 * @template T The type of the success value.
 * @purpose Represents the success branch of a {@link Result}.
 */
export interface OkResult<T> {
  ok: true;
  value: T;
}

/**
 * A failed result carrying an error.
 *
 * @template E The type of the error.
 * @purpose Represents the failure branch of a {@link Result}.
 */
export interface ErrResult<E> {
  ok: false;
  error: E;
}

/**
 * A monadic result: either a successful value or a failure with an error.
 *
 * @template T The type of the success value.
 * @template E The type of the error; defaults to `string`.
 * @purpose Lets fallible operations report failure as a value instead of throwing.
 */
export type Result<T, E = string> = OkResult<T> | ErrResult<E>;
