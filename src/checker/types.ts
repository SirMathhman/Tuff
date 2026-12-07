/** A type with no reference component. */
export interface ScalarType {
  /** The discriminant tag; 'unit' is the type of constructs with no value. */
  kind: "number" | "bool" | "unit";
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
 * Renders a type for diagnostics.
 * @param type - The type to render.
 * @returns A readable name such as '&mut number'.
 */
export function typeName(type: Type): string {
  if (type.kind === "ref") return `&${type.mutable ? "mut " : ""}${typeName(type.inner)}`;
  return type.kind === "unit" ? "no value" : type.kind;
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
