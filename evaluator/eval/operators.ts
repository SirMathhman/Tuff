import { type Result } from "../../core/result.ts";
import { fail, invalidSource, overflow, type TuffError } from "../../core/tuff-error.ts";
import type { CompareOp } from "../../lexer/tokenize.ts";
import type { Link, Scalar } from "../ast/ast.ts";

/**
 * Narrows a scalar to a number for an arithmetic or ordering operator.
 * The parser checks operand types, so a boolean here means the AST was built wrongly.
 * @param value The operand's value.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns Ok with the number, or Err if the value is a boolean.
 */
function numberOf(value: Scalar, position: number, op: string): Result<number, TuffError> {
  if (typeof value === "number") return { ok: true, value };
  return invalidSource(position, {
    message: `"${op}" needs numbers, but one of its operands is a boolean.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Arithmetic and ordering operators work only on numbers.",
    fix: "Use a number here, or combine booleans with && and ||.",
  });
}

/**
 * Narrows a scalar to a boolean for a logical operator or a conditional.
 * The parser checks operand types, so a number here means the AST was built wrongly.
 * @param value The operand's value.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns Ok with the boolean, or Err if the value is a number.
 */
export function booleanOf(value: Scalar, position: number, op: string): Result<boolean, TuffError> {
  if (typeof value === "boolean") return { ok: true, value };
  return invalidSource(position, {
    message: `"${op}" needs booleans, but one of its operands is a number.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Logical operators and conditions work only on booleans.",
    fix: "Compare the number with == or != to get a boolean, such as x != 0.",
  });
}

/**
 * Applies `+`, `-`, `*` or `/` to two numbers.
 * @param left The left operand.
 * @param right The right operand.
 * @param link The operator and its position.
 * @returns Ok with the result, or Err if the divisor is zero or the result overflows.
 */
function arithmetic(left: Scalar, right: Scalar, link: Link): Result<Scalar, TuffError> {
  const a = numberOf(left, link.position, link.op);
  if (!a.ok) return a;
  const b = numberOf(right, link.position, link.op);
  if (!b.ok) return b;

  if (link.op === "/" && b.value === 0) {
    return fail({
      kind: "division-by-zero",
      position: link.position,
      message: "The divisor is zero, and division by zero is undefined.",
      context: `the "/" operator at position ${link.position} with a divisor of 0`,
      why: "A quotient needs a non-zero divisor, because no number multiplied by zero gives a non-zero dividend.",
      fix: "Change the divisor to a non-zero number.",
    });
  }
  const next =
    link.op === "*" ? a.value * b.value
    : link.op === "/" ? Math.trunc(a.value / b.value)
    : link.op === "+" ? a.value + b.value
    : a.value - b.value;

  if (!Number.isSafeInteger(next)) {
    return overflow(link.position, `${a.value} ${link.op} ${b.value}`);
  }
  return { ok: true, value: next };
}

/**
 * Applies one chain link to the value so far and the operand that follows it.
 * @param left The value so far.
 * @param right The value of the link's operand.
 * @param link The operator and its position.
 * @returns Ok with the combined value, or Err describing the failure.
 */
export function applyLink(left: Scalar, right: Scalar, link: Link): Result<Scalar, TuffError> {
  if (link.op === "&&" || link.op === "||") {
    const a = booleanOf(left, link.position, link.op);
    if (!a.ok) return a;
    const b = booleanOf(right, link.position, link.op);
    if (!b.ok) return b;
    return { ok: true, value: link.op === "&&" ? a.value && b.value : a.value || b.value };
  }
  return arithmetic(left, right, link);
}

/**
 * Applies a comparison operator to two scalars.
 * @param left The left operand.
 * @param right The right operand.
 * @param op The comparison operator.
 * @param position Zero-based source index of the operator.
 * @returns Ok with the boolean result, or Err if an ordering operator receives a boolean.
 */
export function compareScalars(left: Scalar, right: Scalar, op: CompareOp, position: number): Result<Scalar, TuffError> {
  if (op === "==") return { ok: true, value: left === right };
  if (op === "!=") return { ok: true, value: left !== right };

  const a = numberOf(left, position, op);
  if (!a.ok) return a;
  const b = numberOf(right, position, op);
  if (!b.ok) return b;
  const ordered =
    op === "<" ? a.value < b.value : op === "<=" ? a.value <= b.value : op === ">" ? a.value > b.value : a.value >= b.value;
  return { ok: true, value: ordered };
}
