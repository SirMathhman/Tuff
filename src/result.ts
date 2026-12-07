export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export const Ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });
