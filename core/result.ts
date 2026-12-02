/** A successful outcome. */
export interface Ok<T> {
  ok: true;
  value: T;
}
/** A failed outcome. */
export interface Err<E> {
  ok: false;
  error: E;
}
/** Either a successful value or a failure. */
export type Result<T, E> = Ok<T> | Err<E>;
