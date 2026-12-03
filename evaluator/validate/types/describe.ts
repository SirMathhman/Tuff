import { isArrayType, isEnumType, isStructType, type Type } from "../base/scope";

/**
 * Names the kind of a value for an error message: boolean, number for any number type, enum, array or struct.
 * @param type The value's type.
 * @returns "boolean", "number", "enum", "array" or "struct".
 */
export function kindOf(type: Type): "boolean" | "number" | "enum" | "array" | "struct" {
  if (isArrayType(type)) return "array";
  if (isStructType(type)) return "struct";
  if (isEnumType(type)) return "enum";
  return type === "boolean" ? "boolean" : "number";
}

/**
 * Names a type for an error message: boolean, number for Int, the suffix name of a fixed-width type, an array type, or a struct's or enum's name.
 * @param type The type.
 * @returns The name shown to the user.
 */
export function typeName(type: Type): string {
  if (isArrayType(type)) return `[${typeName(type.element)}; ${type.length}]`;
  if (isStructType(type) || isEnumType(type)) return type.name;
  if (type === "boolean") return "boolean";
  return type === "Int" ? "number" : type;
}
