import { isNumType, type NumType } from "./numeric.ts";

/** A primitive type a declaration may name: a number type, or Bool for booleans. */
export type DeclaredType = NumType | "Bool";

/** The type written after the colon of a declaration, and where it was written. */
export interface TypeAnnotation {
  /** The name written: a primitive type, such as I32 or Bool, or the name of a struct. */
  name: string;
  /** Zero-based source index of the type's name. */
  position: number;
  /** For an array type such as [I32; 3], the number of elements. Absent for a single value. */
  length?: number;
  /** For a reference type such as &I32 or &mut I32, whether it may be assigned through. Absent for a value type. */
  reference?: "shared" | "mutable";
}

/**
 * Gives the primitive type that a type name stands for, so a value can be converted to it.
 * @param name The name written in an annotation.
 * @returns The primitive type, or undefined if the name is a struct.
 */
export function declaredOf(name: string): DeclaredType | undefined {
  if (name === "Bool") return "Bool";
  return isNumType(name) ? name : undefined;
}
