import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";

/**
 * Reports a block that declares a name twice where one of the two is a type alias.
 * @param name The name declared twice.
 * @param position Zero-based source index of the second declaration.
 * @returns A failed Result describing the conflict.
 */
export function aliasConflict(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `Name "${name}" is already declared in this block.`,
    context: `the second declaration of "${name}" at position ${position}`,
    why: "A type alias shares its block's names with lets, structs, enums and functions, so each name is bound once in a block.",
    fix: "Rename one of the declarations, or remove the duplicate.",
  });
}

/**
 * Reports an array whose element type is an alias of an array, since arrays do not nest.
 * @param name The alias written as the element type.
 * @param position Zero-based source index of the element type's name.
 * @returns A failed Result describing the nesting.
 */
export function arrayAliasAsElement(name: string, position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The type "${name}" is an array, so it cannot be the element type of an array.`,
    context: `the element type "${name}" at position ${position}`,
    why: "An array's elements are single values, and an array of arrays is not a type in Tuff.",
    fix: "Use an alias of a single value type as the element type.",
  });
}
