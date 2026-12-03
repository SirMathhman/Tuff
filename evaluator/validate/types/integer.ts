import type { Expr, RefExpr } from "../../ast/ast";
import type { Num } from "../../ast/numeric";

/**
 * Reads the number that a literal expression denotes, with any minus signs written before it, so -128I8 is -128.
 * @param expr The expression.
 * @returns The number with its type, or undefined if the expression is not a literal number.
 */
export function literalNumber(expr: Expr | RefExpr): Num | undefined {
  if (expr.kind === "negate") {
    const inner = literalNumber(expr.operand);
    return inner === undefined ? undefined : { value: 0 - inner.value, type: inner.type };
  }
  if (expr.kind !== "literal" || typeof expr.value === "boolean") return undefined;
  return expr.value;
}

/**
 * Reads the integer that a plain integer expression denotes: an Int literal, with any minus signs written before it.
 * @param expr The expression.
 * @returns The integer, or undefined if the expression is not a plain Int literal.
 */
export function plainInteger(expr: Expr | RefExpr): number | undefined {
  const number = literalNumber(expr);
  return number?.type === "Int" ? number.value : undefined;
}
