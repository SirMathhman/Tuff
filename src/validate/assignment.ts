import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import {
  typeMismatch,
  typesEqual,
  type BindingTable,
  type TuffType,
} from "./types.ts";

/**
 * Checks that an assignment target is declared, mutable, and of the same type as the assigned value.
 *
 * @param name - The variable being assigned.
 * @param position - The source position of the assignment.
 * @param valueType - The inferred type of the assigned value.
 * @param bindings - The bindings visible at this point; for a `global.this` write this is the top-level table.
 * @returns Ok when the target is assignable, or a validate diagnostic.
 * @purpose Centralizes the defined-and-mutable-and-same-type rule so every assignment site shares one implementation.
 */
export function checkAssignmentTarget(
  name: string,
  position: number,
  valueType: TuffType,
  bindings: BindingTable,
): Result<TuffType, TuffError> {
  const bound = bindings.get(name);
  if (bound === undefined) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `undefined variable '${name}'`,
        position,
        hint: "declare it with 'let name = value' before using it",
      },
    };
  }
  if (!bound.mutable) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `variable '${name}' is not mutable`,
        position,
        hint: "declare it with 'let mut name = value' to allow reassignment",
      },
    };
  }
  if (!typesEqual(valueType, bound.type)) {
    return typeMismatch(valueType, bound.type, position);
  }
  return { ok: true, value: bound.type };
}
