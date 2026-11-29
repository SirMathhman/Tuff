import type { Expression } from "./ast.ts";
import { formatError, type TuffError } from "./errors.ts";
import { lex } from "./lexer.ts";
import { parse } from "./parser.ts";
import type { Result } from "./result.ts";

/**
 * Interprets a Tuff source string as an arithmetic expression.
 *
 * @param tuffSource - The Tuff source to interpret.
 * @returns The computed number on success, or an error describing the invalid source.
 * @purpose Entry point of the Tuff interpreter; turns source text into a result.
 */
export function interpretTuff(tuffSource: string): Result<number> {
  const lexed = lex(tuffSource);
  if (!lexed.ok) {
    return { ok: false, error: formatError(lexed.error) };
  }
  const parsed = parse(lexed.value);
  if (!parsed.ok) {
    return { ok: false, error: formatError(parsed.error) };
  }
  const evaluated = evaluate(parsed.value);
  if (!evaluated.ok) {
    return { ok: false, error: formatError(evaluated.error) };
  }
  return { ok: true, value: evaluated.value };
}

/**
 * Evaluates a parsed Tuff expression to a number.
 *
 * @param expr - The expression to evaluate.
 * @returns The numeric value on success, or an eval diagnostic for division by zero.
 * @purpose Walks the binary AST and computes the value of an arithmetic expression.
 */
function evaluate(expr: Expression): Result<number, TuffError> {
  if (expr.kind === "int") {
    return { ok: true, value: expr.value };
  }
  if (expr.kind === "unary") {
    const operand = evaluate(expr.operand);
    if (!operand.ok) {
      return operand;
    }
    return { ok: true, value: -operand.value };
  }
  const left = evaluate(expr.left);
  if (!left.ok) {
    return left;
  }
  const right = evaluate(expr.right);
  if (!right.ok) {
    return right;
  }
  switch (expr.op) {
    case "+":
      return { ok: true, value: left.value + right.value };
    case "-":
      return { ok: true, value: left.value - right.value };
    case "*":
      return { ok: true, value: left.value * right.value };
    case "/":
      if (right.value === 0) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: "division by zero",
            position: expr.position,
            hint: "replace the divisor with a non-zero value",
          },
        };
      }
      return { ok: true, value: Math.trunc(left.value / right.value) };
  }
}
