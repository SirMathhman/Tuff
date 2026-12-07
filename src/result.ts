/** A successful result containing a value. */
export interface OkResult<T> {
  /** Indicates this is a success result. */
  ok: true;
  /** The success value. */
  value: T;
}

/** A failed result containing an error. */
export interface ErrResult<E> {
  /** Indicates this is a failure result. */
  ok: false;
  /** The error value. */
  error: E;
}

/** A discriminated union representing either a success value or an error. */
export type Result<T, E> = OkResult<T> | ErrResult<E>;

/**
 * Wraps a value in a successful Result.
 * @param value - The success value.
 * @returns A Result with ok set to true and the provided value.
 */
export const Ok = <T>(value: T): OkResult<T> => ({ ok: true, value });

/**
 * Wraps an error in a failed Result.
 * @param error - The error value.
 * @returns A Result with ok set to false and the provided error.
 */
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });
