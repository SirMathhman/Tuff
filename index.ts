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
 * Interprets a Tuff source string as a sum of integer literals.
 *
 * @param tuffSource - The Tuff source to interpret.
 * @returns The summed integer on success, or an error describing the invalid source.
 * @purpose Entry point of the Tuff interpreter; turns source text into a result.
 */
export function interpretTuff(tuffSource: string): Result<number> {
  let total = 0;
  for (const term of tuffSource.split("+")) {
    const digits = term.trim();
    if (!/^\d+$/.test(digits)) {
      return {
        ok: false,
        error: `invalid Tuff source: expected an integer literal, got ${JSON.stringify(tuffSource)}`,
      };
    }
    total += Number(digits);
  }
  return { ok: true, value: total };
}
