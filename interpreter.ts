import type { Expression } from "./ast.ts";
import { formatError } from "./errors.ts";
import { lex } from "./lexer.ts";
import { parse } from "./parser.ts";
import type { Result } from "./result.ts";

/**
 * Interprets a Tuff source string as a sum of integer literals.
 *
 * @param tuffSource - The Tuff source to interpret.
 * @returns The summed integer on success, or an error describing the invalid source.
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
 * @purpose Walks the AST and computes the value of a sum of integer literals.
 */
function evaluate(expr: Expression): number {
  if (expr.kind === "int") {
    return expr.value;
  }
  return expr.terms.reduce(
    (total, term) => (term.op === "+" ? total + term.value : total - term.value),
    0,
  );
}
