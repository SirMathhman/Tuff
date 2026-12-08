/** A base scalar type name understood by every stage that mentions types. */
export type BaseTypeName =
  | "Bool"
  | "Char"
  | "Int"
  | "I8"
  | "U8"
  | "I16"
  | "U16"
  | "I32"
  | "U32"
  | "I64"
  | "U64"
  | "ISize"
  | "USize"
  | "F32"
  | "F64"
  | "Str";

/** Every base type name. One shared definition consumed by the grammar and the type system. */
export const BASE_TYPE_NAMES: readonly BaseTypeName[] = [
  "Bool",
  "Char",
  "Int",
  "I8",
  "U8",
  "I16",
  "U16",
  "I32",
  "U32",
  "I64",
  "U64",
  "ISize",
  "USize",
  "F32",
  "F64",
  "Str",
];

/** The float type names a numeric literal suffix may carry. */
export type FloatTypeName = "F32" | "F64";

/** Every float type name, in canonical order. */
export const FLOAT_TYPE_NAMES: readonly FloatTypeName[] = ["F32", "F64"];

/** The integer type names a numeric literal suffix may carry. */
export type IntegerTypeName = Exclude<
  BaseTypeName,
  "Bool" | "Char" | "Int" | "Str" | FloatTypeName
>;

/** The numeric type names a literal suffix may carry: every integer width and float. */
export type NumericTypeName = IntegerTypeName | FloatTypeName;

/** The greatest magnitude a Tuff number can hold, since numbers are safe integers. */
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/**
 * The inclusive value ranges of the suffixed integer types: the single source
 * of truth for every stage. Widths wider than a safe integer are capped at
 * Number.MAX_SAFE_INTEGER, which literals beyond that already fail to check.
 * 'ISize' and 'USize' are types of their own that take the 64-bit ranges for
 * now.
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
  ISize: [-MAX_SAFE, MAX_SAFE],
  USize: [0, MAX_SAFE],
};

/** The suffixed integer widths in canonical order, derived from INTEGER_RANGES. */
export const WIDTH_NAMES: readonly IntegerTypeName[] =
  Object.keys(INTEGER_RANGES).filter(isIntegerTypeName);

/** The internal scalar-kind tags: every base name's tag, each numeric width in lowercase. */
export type ScalarTag =
  "bool" | "char" | "str" | "number" | Lowercase<IntegerTypeName> | Lowercase<FloatTypeName>;

/**
 * Maps each base type name to its internal scalar kind tag: 'Bool' is "bool",
 * 'Char' is "char", 'Str' is "str", 'Int' is "number", and each integer width
 * and float is its lowercase name. The record's keys are checked against
 * BaseTypeName.
 */
export const SCALAR_FOR_NAME: Record<BaseTypeName, ScalarTag> = {
  Bool: "bool",
  Char: "char",
  Str: "str",
  Int: "number",
  I8: "i8",
  U8: "u8",
  I16: "i16",
  U16: "u16",
  I32: "i32",
  U32: "u32",
  I64: "i64",
  U64: "u64",
  ISize: "isize",
  USize: "usize",
  F32: "f32",
  F64: "f64",
};

/**
 * Tests whether a word names one of the base scalar types.
 * @param word - The scanned word.
 * @returns True when the word names a base type.
 */
export function isBaseTypeName(word: string): word is BaseTypeName {
  return BASE_TYPE_NAMES.some((known) => known === word);
}

/**
 * Tests whether a word names one of the suffixed integer types.
 * @param word - The scanned word.
 * @returns True when the word is an integer type name.
 */
export function isIntegerTypeName(word: string): word is IntegerTypeName {
  return Object.hasOwn(INTEGER_RANGES, word);
}

/**
 * Tests whether a word names one of the float types.
 * @param word - The scanned word.
 * @returns True when the word is a float type name.
 */
export function isFloatTypeName(word: string): word is FloatTypeName {
  return FLOAT_TYPE_NAMES.some((known) => known === word);
}
