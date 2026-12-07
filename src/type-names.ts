/** A base scalar type name understood by every stage that mentions types. */
export type BaseTypeName =
  "Bool" | "Int" | "I8" | "U8" | "I16" | "U16" | "I32" | "U32" | "I64" | "U64";

/** Every base type name. One shared definition consumed by the grammar and the type system. */
export const BASE_TYPE_NAMES: readonly BaseTypeName[] = [
  "Bool",
  "Int",
  "I8",
  "U8",
  "I16",
  "U16",
  "I32",
  "U32",
  "I64",
  "U64",
];

/** The integer type names a numeric literal suffix may carry. */
export type IntegerTypeName = Exclude<BaseTypeName, "Bool" | "Int">;

/** The greatest magnitude a Tuff number can hold, since numbers are safe integers. */
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/**
 * The inclusive value ranges of the suffixed integer types. Widths wider than
 * a safe integer are capped at Number.MAX_SAFE_INTEGER, which literals beyond
 * that already fail to check.
 */
export const INTEGER_RANGES: Record<IntegerTypeName, readonly [number, number]> = {
  I8: [-128, 127],
  U8: [0, 255],
  I16: [-32768, 32767],
  U16: [0, 65535],
  I32: [-2147483648, 2147483647],
  U32: [0, 4294967295],
  I64: [-MAX_SAFE, MAX_SAFE],
  U64: [0, MAX_SAFE],
};

/**
 * Tests whether a word names one of the suffixed integer types.
 * @param word - The scanned word.
 * @returns True when the word is an integer type name.
 */
export function isIntegerTypeName(word: string): word is IntegerTypeName {
  return Object.hasOwn(INTEGER_RANGES, word);
}
