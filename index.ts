export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export const Ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export interface Diagnostic {
  message: string;
}

export function executeTuff(tuffSource: string): Result<number, Diagnostic> {
  const trimmed = tuffSource.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return Err({ message: `Invalid Tuff source: ${JSON.stringify(tuffSource)}` });
  }
  return Ok(Number(trimmed));
}
