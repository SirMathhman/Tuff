import type { CompOp } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import { isIntType, typeMismatch, typesEqual, type TuffType } from "./types.ts";

/**
 * Checks that a comparison's operands respect its type rule: ordering comparisons take integers, equality comparisons take two values of the same type.
 *
 * @param op - The comparison operator.
 * @param leftType - The inferred type of the left operand.
 * @param rightType - The inferred type of the right operand.
 * @param position - The source position of the comparison.
 * @returns Ok with the boolean result type, or a validate diagnostic.
 * @purpose Centralizes the comparison type rule so every comparison site shares one implementation.
 */
export function checkComparison(
  op: CompOp,
  leftType: TuffType,
  rightType: TuffType,
  position: number,
): Result<TuffType, TuffError> {
  if (op === "==" || op === "!=") {
    // Equality compares any two integer widths against each other; otherwise
    // the two sides must name the same type.
    const bothInts = isIntType(leftType) && isIntType(rightType);
    if (!bothInts && !typesEqual(leftType, rightType)) {
      return typeMismatch(leftType, rightType, position, op);
    }
    return { ok: true, value: "bool" };
  }
  if (!isIntType(leftType)) {
    return typeMismatch(leftType, "int", position, op);
  }
  if (!isIntType(rightType)) {
    return typeMismatch(rightType, "int", position, op);
  }
  return { ok: true, value: "bool" };
}
