import {
  SCALAR_FOR_NAME,
  WIDTH_NAMES,
  type BaseTypeName,
  type IntegerTypeName,
} from "../type-names.ts";
import type { TypePointerLevel } from "../parser/ast.ts";

/** A narrow integer scalar kind, derived from the shared width names. */
export type NarrowKind = Lowercase<IntegerTypeName>;

/** Every scalar kind tag the type system uses. */
export type ScalarKind = "number" | "bool" | "unit" | "infer" | NarrowKind;

/** A type with no reference component. */
export interface ScalarType {
  /** The discriminant tag; 'unit' is the type of constructs with no value. */
  kind: ScalarKind;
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

/**
 * The placeholder standing for a return type still being inferred. It exists
 * only inside an inference pass and must never reach a checked program.
 */
export const INFERRED: ScalarType = { kind: "infer" };

/** Whether return-type inference is currently running. */
let inferring = false;

/**
 * Opens or closes the inference window. While open, the placeholder compares
 * equal to every type so inference can proceed past unresolved calls; a real
 * check runs only after every placeholder has been replaced or rejected.
 * @param on - True to open the window, false to close it.
 */
export function setInferring(on: boolean): void {
  inferring = on;
}

/** The scalar type of each suffixed integer width, derived from the shared table. */
export const INTEGER_TYPES: Record<IntegerTypeName, ScalarType> = Object.fromEntries(
  WIDTH_NAMES.map((name) => [name, { kind: SCALAR_FOR_NAME[name] as NarrowKind }]),
) as Record<IntegerTypeName, ScalarType>;

/** The language-facing names of the suffixed widths, keyed by lowercase kind. */
const NAME_FOR_KIND: Partial<Record<NarrowKind, string>> = Object.fromEntries(
  WIDTH_NAMES.map((name) => [name.toLowerCase(), name]),
) as Partial<Record<NarrowKind, string>>;

/** The scalar kinds that hold a number, including every suffixed width. */
const NUMERIC_KINDS: readonly ScalarKind[] = [
  "number",
  ...(WIDTH_NAMES.map((n) => n.toLowerCase()) as NarrowKind[]),
];

/**
 * Looks up the scalar kind an 'is' type name tests against.
 * @param name - The base type name written after 'is'.
 * @returns The scalar kind the name denotes.
 */
export function scalarForName(name: BaseTypeName): ScalarKind {
  return SCALAR_FOR_NAME[name] as ScalarKind;
}

/**
 * Builds the static type an annotation names: the base name's scalar wrapped
 * in one reference layer per pointer level, outermost first as written.
 * @param pointers - The pointer levels written before the base name.
 * @param name - The base type name.
 * @returns The type the annotation declares.
 */
export function typeForAnnotation(pointers: readonly TypePointerLevel[], name: BaseTypeName): Type {
  let type: Type = { kind: scalarForName(name) };
  for (let i = pointers.length - 1; i >= 0; i--) {
    type = { kind: "ref", mutable: pointers[i]!.mutable, inner: type };
  }
  return type;
}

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
  return type.kind !== "ref" && Object.hasOwn(NAME_FOR_KIND, type.kind);
}

/**
 * Renders a type for diagnostics.
 * @param type - The type to render.
 * @returns A readable name such as '&mut number' or '&mut U8'.
 */
export function typeName(type: Type): string {
  if (type.kind === "ref") return `&${type.mutable ? "mut " : ""}${typeName(type.inner)}`;
  if (type.kind === "unit") return "no value";
  if (type.kind === "infer") return "an inferred type";
  const narrow = NAME_FOR_KIND[type.kind as NarrowKind];
  return narrow ?? type.kind;
}

/**
 * Tests whether a type is the inference placeholder, at any reference depth.
 * @param type - The type to test.
 * @returns True when the placeholder occurs anywhere inside it.
 */
export function hasInferred(type: Type): boolean {
  return type.kind === "infer" || (type.kind === "ref" && hasInferred(type.inner));
}

/**
 * Compares two types structurally. Inside an inference window the placeholder
 * compares equal to everything so unresolved calls do not block inference;
 * outside one it is never equal, since real checks must see concrete types.
 * @param a - The first type.
 * @param b - The second type.
 * @returns True if the types are identical.
 */
export function sameType(a: Type, b: Type): boolean {
  if (a.kind === "infer" || b.kind === "infer") return inferring;
  return typeName(a) === typeName(b);
}
