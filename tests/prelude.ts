// Guarded arithmetic for test programs: arithmetic on variables must be proven
// not to overflow, which these helpers do once. Each yields 0 outside its guard.

/** Defines 'plus', a guarded I32 addition. */
export const PLUS =
  "fn plus(a : I32, b : I32) : I32 => { let mut r : I32 = 0; if (b >= 0) { if (a <= max<I32>() - b) { r = a + b } }; r }; ";

/** Defines 'minus', a guarded I32 subtraction. */
export const MINUS =
  "fn minus(a : I32, b : I32) : I32 => { let mut r : I32 = 0; if (b >= 0) { if (a >= min<I32>() + b) { r = a - b } }; r }; ";

/** Defines 'times', a guarded I32 multiplication. */
export const TIMES =
  "fn times(a : I32, b : I32) : I32 => { let mut r : I32 = 0; if (a >= 0) { if (b >= 0) { if (b != 0) { if (a <= max<I32>() / b) { r = a * b } } } }; r }; ";

/**
 * Defines 'plus' for another width, named after it, e.g. 'plusU8'.
 * @param width - The width's type name.
 * @returns The Tuff declaration.
 */
export const plusFor = (width: string): string =>
  PLUS.replace("plus(", `plus${width}(`).replaceAll("I32", width);

/**
 * Defines 'times' for another width, named after it, e.g. 'timesU8'.
 * @param width - The width's type name.
 * @returns The Tuff declaration.
 */
export const timesFor = (width: string): string =>
  TIMES.replace("times(", `times${width}(`).replaceAll("I32", width);
