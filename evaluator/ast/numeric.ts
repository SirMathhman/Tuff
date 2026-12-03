import type { NumberToken, NumSuffix } from "../../lexer/tokens.ts";

/** A number's type: plain Int, or a fixed-width signed or unsigned integer named by its suffix. */
export type NumType = "Int" | NumSuffix;

/** The name of every number type, as written in source. */
export const NUM_TYPE_NAMES: readonly NumType[] = ["Int", "U8", "U16", "U32", "U64", "I8", "I16", "I32", "I64"];

/** The inclusive bounds of a type. */
export interface NumRange {
  /** The smallest value the type holds. */
  min: number;
  /** The largest value the type holds. */
  max: number;
}

/** A number at run time: its value and the type it carries. */
export interface Num {
  /** The integer value. */
  value: number;
  /** The type the value carries. */
  type: NumType;
}

/** The bounds of each type. Int is limited to the safe integer range that JavaScript numbers hold exactly. */
const RANGES: Record<NumType, NumRange> = {
  Int: { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
  U8: { min: 0, max: 2 ** 8 - 1 },
  U16: { min: 0, max: 2 ** 16 - 1 },
  U32: { min: 0, max: 2 ** 32 - 1 },
  U64: { min: 0, max: 2 ** 64 - 1 },
  I8: { min: -(2 ** 7), max: 2 ** 7 - 1 },
  I16: { min: -(2 ** 15), max: 2 ** 15 - 1 },
  I32: { min: -(2 ** 31), max: 2 ** 31 - 1 },
  I64: { min: -(2 ** 63), max: 2 ** 63 - 1 },
};

/** The fixed-width types, from narrowest to widest, which a mixed pair of types is widened to. */
const WIDENING: NumType[] = ["I8", "U8", "I16", "U16", "I32", "U32", "I64", "U64"];

/**
 * Returns the bounds of a type.
 * @param type The type.
 * @returns Its inclusive range.
 */
export function rangeOf(type: NumType): NumRange {
  return RANGES[type];
}

/**
 * Reports whether a name is a number type.
 * @param name The name as written in source.
 * @returns True if the name is one of the number types.
 */
export function isNumType(name: string): name is NumType {
  return (NUM_TYPE_NAMES as readonly string[]).includes(name);
}

/**
 * Reports whether a value lies within a type's bounds.
 * @param type The type.
 * @param value The value to check.
 * @returns True if the value is an integer within the type's range.
 */
export function fits(type: NumType, value: number): boolean {
  const range = rangeOf(type);
  return Number.isInteger(value) && value >= range.min && value <= range.max;
}

/**
 * Finds the type that two numbers combine to: an Int adopts the other type, and two fixed-width types widen to the
 * narrowest fixed-width type whose range holds both.
 * @param a The first type.
 * @param b The second type.
 * @returns The common type, or undefined if no type holds both ranges.
 */
export function commonType(a: NumType, b: NumType): NumType | undefined {
  if (a === "Int") return b;
  if (b === "Int") return a;
  if (a === b) return a;

  for (const candidate of WIDENING) {
    if (contains(candidate, a) && contains(candidate, b)) return candidate;
  }
  return undefined;
}

/**
 * Reports whether one type's range includes every value of another.
 * @param outer The type that may hold the other.
 * @param inner The type whose values must fit.
 * @returns True if every value of inner is within outer.
 */
export function contains(outer: NumType, inner: NumType): boolean {
  const a = rangeOf(outer);
  const b = rangeOf(inner);
  return a.min <= b.min && a.max >= b.max;
}

/**
 * Builds the typed number that a number token stands for: its value, with the suffix's type or Int when it has none.
 * @param token The number token.
 * @returns The typed number.
 */
export function numOf(token: NumberToken): Num {
  return { value: token.value, type: token.suffix ?? "Int" };
}
