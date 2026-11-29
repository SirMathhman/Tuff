import type { Expression } from "./ast.ts";
import { formatError } from "./errors.ts";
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
  return { ok: true, value: evaluate(parsed.value) };
}

/**
 * Evaluates a parsed Tuff expression to a number.
 *
 * @param expr - The expression to evaluate.
 * @returns The numeric value of the expression.
 * @purpose Walks the binary AST and computes the value of an arithmetic expression.
 */
function evaluate(expr: Expression): number {
  if (expr.kind === "int") {
    return expr.value;
  }
  const left = evaluate(expr.left);
  const right = evaluate(expr.right);
  switch (expr.op) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
  }
}
