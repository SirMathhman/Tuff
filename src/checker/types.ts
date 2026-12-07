import type { BaseTypeName, IntegerTypeName } from "../type-names.ts";

/** A type with no reference component. */
export interface ScalarType {
  /** The discriminant tag; 'unit' is the type of constructs with no value. */
  kind: "number" | "bool" | "unit" | "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "i64" | "u64";
}

/** The type of a reference. */
export interface RefType {
  /** The discriminant tag. */
  kind: "ref";
  /** Whether the reference is '&mut'. */
  mutable: boolean;
  /** The referenced type. */
  inner: Type;
}

/** A Tuff static type. */
export type Type = ScalarType | RefType;

/** The number type. */
export const NUMBER: ScalarType = { kind: "number" };

/** The boolean type. */
export const BOOL: ScalarType = { kind: "bool" };

/** The type of constructs with no value. */
export const UNIT: ScalarType = { kind: "unit" };

/** The scalar type of each suffixed integer width. */
export const INTEGER_TYPES: Record<IntegerTypeName, ScalarType> = {
  I8: { kind: "i8" },
  U8: { kind: "u8" },
  I16: { kind: "i16" },
  U16: { kind: "u16" },
  I32: { kind: "i32" },
  U32: { kind: "u32" },
  I64: { kind: "i64" },
  U64: { kind: "u64" },
};

/** Maps each base type name to the scalar kind that checks against it. */
const SCALAR_FOR_NAME: Record<BaseTypeName, ScalarType["kind"]> = {
  Bool: "bool",
  Int: "number",
  I8: "i8",
  U8: "u8",
  I16: "i16",
  U16: "u16",
  I32: "i32",
  U32: "u32",
  I64: "i64",
  U64: "u64",
};

/**
 * Looks up the scalar kind an 'is' type name tests against.
 * @param name - The base type name written after 'is'.
 * @returns The scalar kind the name denotes.
 */
export function scalarForName(name: BaseTypeName): ScalarType["kind"] {
  return SCALAR_FOR_NAME[name];
}

/** The language-facing names of the suffixed integer widths, keyed by scalar kind. */
const NARROW_NAMES: Partial<Record<ScalarType["kind"], string>> = {
  i8: "I8",
  u8: "U8",
  i16: "I16",
  u16: "U16",
  i32: "I32",
  u32: "U32",
  i64: "I64",
  u64: "U64",
};

/** The scalar kinds that hold a number, including every suffixed width. */
const NUMERIC_KINDS: readonly ScalarType["kind"][] = [
  "number",
  "i8",
  "u8",
  "i16",
  "u16",
  "i32",
  "u32",
  "i64",
  "u64",
];

/**
 * Tests whether a type is any numeric scalar, at any width.
 * @param type - The type to test.
 * @returns True for 'number' and every suffixed integer width.
 */
export function isNumeric(type: Type): boolean {
  return type.kind !== "ref" && NUMERIC_KINDS.includes(type.kind);
}

/**
 * Tests whether a type is one of the eight suffixed integer widths.
 * @param type - The type to test.
 * @returns True for 'I8' through 'U64', but not for 'Int', 'bool', or references.
 */
export function isNarrowInteger(type: Type): boolean {
  return type.kind !== "ref" && Object.hasOwn(NARROW_NAMES, type.kind);
}

/**
 * Renders a type for diagnostics.
 * @param type - The type to render.
 * @returns A readable name such as '&mut number' or '&mut U8'.
 */
export function typeName(type: Type): string {
  if (type.kind === "ref") return `&${type.mutable ? "mut " : ""}${typeName(type.inner)}`;
  if (type.kind === "unit") return "no value";
  return NARROW_NAMES[type.kind] ?? type.kind;
}

/**
 * Compares two types structurally.
 * @param a - The first type.
 * @param b - The second type.
 * @returns True if the types are identical.
 */
export function sameType(a: Type, b: Type): boolean {
  return typeName(a) === typeName(b);
}
