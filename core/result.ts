/** A successful outcome. */
export interface Ok<T> {
  /** Always true for a successful outcome. */
  ok: true;
  /** The successful value. */
  value: T;
}
/** A failed outcome. */
export interface Err<E> {
  /** Always false for a failed outcome. */
  ok: false;
  /** The failure value. */
  error: E;
}
/** Either a successful value or a failure. */
export type Result<T, E> = Ok<T> | Err<E>;
