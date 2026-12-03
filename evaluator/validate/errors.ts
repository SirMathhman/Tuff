import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import { type ValueType } from "./scope.ts";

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
    return invalidSource(position, {
      message: `"${op}" needs numbers, but one of its operands is a ${found}.`,
      context: `the "${op}" operator at position ${position}`,
      why: "Arithmetic operators work only on numbers, and a boolean does not convert to one.",
      fix: "Use a number here, or combine booleans with && and ||.",
    });
  }
  return invalidSource(position, {
    message: `"${op}" needs booleans, but one of its operands is a ${found}.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Logical operators work only on booleans, and a number does not convert to one.",
    fix: "Compare the number with == or != to get a boolean, such as x != 0.",
  });
}
