import { formatError } from "./errors.ts";
import { evaluateProgram } from "./evaluator.ts";
import { lex } from "./lexer.ts";
import { parse } from "./parser.ts";
import type { Result } from "./result.ts";

/**
 * Interprets a Tuff source string as a program of let statements and an expression.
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
  const evaluated = evaluateProgram(parsed.value, new Map());
  if (!evaluated.ok) {
    return { ok: false, error: formatError(evaluated.error) };
  }
  return { ok: true, value: evaluated.value };
}
