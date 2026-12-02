/** A successful outcome. */
export type Ok<T> = { ok: true; value: T };
/** A failed outcome. */
export type Err<E> = { ok: false; error: E };
/** Either a successful value or a failure. */
export type Result<T, E> = Ok<T> | Err<E>;

/** A structured interpretation failure. */
export type TuffError =
  | { kind: "invalid-source"; position: number; message: string }
  | { kind: "exit-code-out-of-range"; position: number; message: string };

/**
 * Interprets Tuff source code.
 * @param tuffSource The Tuff source code.
 * @returns Ok with the exit code (0 to 255), or Err describing the failure.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  const invalid = tuffSource.search(/\D/);
  if (tuffSource === "" || invalid !== -1) {
    const position = invalid === -1 ? 0 : invalid;
    return {
      ok: false,
      error: { kind: "invalid-source", position, message: "Expected a decimal integer." },
    };
  }
  const code = Number(tuffSource);
  if (code > 255) {
    return {
      ok: false,
      error: { kind: "exit-code-out-of-range", position: 0, message: "Exit code must be 0 to 255." },
    };
  }
  return { ok: true, value: code };
}
