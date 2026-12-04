import type { DeclaredType } from "../../ast/annotation";
import type { NumType } from "../../ast/numeric";

/** The type of a scalar value: a boolean, or a number type. */
export type ScalarType = "boolean" | NumType;

/** The type of an enum: its name, and its variants in declaration order. Two enum types are the same when their names match. */
export interface EnumType {
  /** Discriminant for enum types. */
  kind: "enum";
  /** The name the enum was declared with. */
  name: string;
  /** The variant names, in declaration order. */
  variants: string[];
}

/** The type of a value that an expression produces: a scalar, or a value of an enum. */
export type ValueType = ScalarType | EnumType;

/** The type of a fixed-length array: the type of every element, and how many there are. Enum values are not stored in arrays. */
export interface ArrayType {
  /** Discriminant for array types. */
  kind: "array";
  /** The type of every element. */
  element: ScalarType | FunctionType;
  /** The number of elements. */
  length: number;
}

/** One field of a struct type: its type, and whether the declaration marked it mut. */
export interface StructField {
  /** The type of the field. */
  type: Type;
  /** Whether the field may be assigned, which also requires the struct's name to be let mut. */
  mutable: boolean;
}

/** The type of a struct: its name, and its fields by name. */
export interface StructType {
  /** Discriminant for struct types. */
  kind: "struct";
  /** The name the struct was declared with. */
  name: string;
  /** The fields, keyed by name. */
  fields: Map<string, StructField>;
  /** For a record of a block, the functions that the block declares, keyed by name. A method call reaches one of them. Absent for a declared struct. */
  functions?: Map<string, FunctionBinding>;
}

/** The type of a function value: the type of each parameter, and of the result. Parameters and results are never references. */
export interface FunctionType {
  /** Discriminant for function types. */
  kind: "function-type";
  /** The types of the parameters, in order. */
  params: Type[];
  /** The type of the result. */
  result: Type;
}

/** The type of any value that a name can hold: a scalar, an enum value, an array, a struct or a function. */
export type Type = ValueType | ArrayType | StructType | FunctionType;

/**
 * Reports whether a type is a function type.
 * @param type The type.
 * @returns True for a function type.
 */
export function isFunctionType(type: Type): type is FunctionType {
  return typeof type === "object" && type.kind === "function-type";
}

/**
 * Reports whether a type is an array type.
 * @param type The type.
 * @returns True for an array type.
 */
export function isArrayType(type: Type): type is ArrayType {
  return typeof type === "object" && type.kind === "array";
}

/**
 * Reports whether a type is a struct type.
 * @param type The type.
 * @returns True for a struct type.
 */
export function isStructType(type: Type): type is StructType {
  return typeof type === "object" && type.kind === "struct";
}

/**
 * Reports whether a type is an enum type.
 * @param type The type.
 * @returns True for an enum type.
 */
export function isEnumType(type: Type): type is EnumType {
  return typeof type === "object" && type.kind === "enum";
}

/**
 * Gives the value type that a declared type stands for: Bool is boolean, and a number type is itself.
 * @param type The type written in an annotation.
 * @returns The matching value type.
 */
export function valueTypeOf(type: DeclaredType): ScalarType {
  return type === "Bool" ? "boolean" : type;
}

/**
 * Reports whether two types are the same: the same scalar, arrays of the same element type and length, or the same struct or enum.
 * @param a The first type.
 * @param b The second type.
 * @returns True if the types are the same.
 */
export function sameType(a: Type, b: Type): boolean {
  if (isArrayType(a)) return isArrayType(b) && a.length === b.length && sameType(a.element, b.element);
  if (isStructType(a)) return isStructType(b) && a.name === b.name;
  if (isFunctionType(a)) return isFunctionType(b) && a.params.length === b.params.length && a.params.every((param, index) => sameType(param, b.params[index] ?? param)) && sameType(a.result, b.result);
  if (isEnumType(a)) return a === b;
  return a === b;
}

/** One parameter or result of a function: its type, and for a reference, whether it may be assigned through. */
export interface SignatureType {
  /** The parameter's name, or the function's name for its result. */
  name: string;
  /** The type of the value, or of the value a reference points at. */
  type: Type;
  /** For a reference type, whether it is shared (&) or mutable (&mut). Absent for a value. */
  reference?: "shared" | "mutable";
}

/** A function declared in a block: its parameter and result types. Its name is a callable, not a value. */
export interface FunctionBinding {
  /** Discriminant for function names. */
  kind: "function";
  /** The parameters, in order. */
  params: SignatureType[];
  /** The result type. */
  result: SignatureType;
  /** For a reference result, the index of the parameter that the result refers to. */
  resultParam?: number;
  /** For an inferred result whose body is a plain integer literal, the integer, so that a function value fits a declared result by its value. */
  literal?: number;
}

