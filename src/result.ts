/** A discriminated union representing either a success value or an error. */
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/**
 * Wraps a value in a successful Result.
 * @param value - The success value.
 * @returns A Result with ok set to true and the provided value.
 */
export const Ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

/**
 * Wraps an error in a failed Result.
 * @param error - The error value.
 * @returns A Result with ok set to false and the provided error.
 */
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });
