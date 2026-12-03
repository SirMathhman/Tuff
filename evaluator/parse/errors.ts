import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import { type Typed, type ValueType } from "./cursor.ts";

/**
 * Builds the error for input nested deeper than MAX_NESTING.
 * @param position Zero-based source index of the opener that exceeds the limit.
 * @returns A failed Result explaining the nesting limit.
 */
export function nestingError(position: number): Result<Typed, TuffError> {
  return invalidSource(
    position,
    "Groups and conditionals are nested more than 1,000 levels deep, so the parser stops here to avoid exhausting the stack.",
    "Reduce the nesting to 1,000 levels or fewer.",
  );
}

/**
 * Reports an operand whose type does not match what its operator requires.
 * @param found The type of the operand.
 * @param required The type the operator requires.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns A failed Result naming the mismatch.
 */
export function typeMismatch(found: ValueType, required: ValueType, position: number, op: string): Result<never, TuffError> {
  if (required === "number") {
    return invalidSource(
      position,
      `"${op}" needs numbers, but one of its operands is a ${found}.`,
      "Use a number here, or combine booleans with && and ||.",
    );
  }
  return invalidSource(
    position,
    `"${op}" needs booleans, but one of its operands is a ${found}.`,
    "Compare the number with == or != to get a boolean, such as x != 0.",
  );
}
