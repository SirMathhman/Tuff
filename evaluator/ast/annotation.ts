import type { NumType } from "./numeric.ts";

/** A type a declaration may name after its colon: a number type, or Bool for booleans. */
export type DeclaredType = NumType | "Bool";

/** The type written after the colon of a declaration, and where it was written. */
export interface TypeAnnotation {
  /** The type the declaration names. */
  type: DeclaredType;
  /** Zero-based source index of the type's name. */
  position: number;
  /** For an array type such as [I32; 3], the number of elements. Absent for a single value. */
  length?: number;
}
