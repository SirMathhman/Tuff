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

/**
 * Interprets a Tuff source string as an integer literal.
 *
 * @param tuffSource - The Tuff source to interpret.
 * @returns The parsed integer on success, or an error describing the invalid source.
 * @purpose Entry point of the Tuff interpreter; turns source text into a result.
 */
export function interpretTuff(tuffSource: string): Result<number> {
  const digits = /^(\d+)$/.exec(tuffSource)?.[1];
  if (digits === undefined) {
    return {
      ok: false,
      error: `invalid Tuff source: expected an integer literal, got ${JSON.stringify(tuffSource)}`,
    };
  }
  return { ok: true, value: Number(digits) };
}
