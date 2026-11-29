export type Result<T, E = string> =
  | { ok: true; value: T }
  | { ok: false; error: E };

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
