import { formatError } from "./errors.ts";
import { evaluateProgram, type Value } from "./evaluator/index.ts";
import { lex } from "./lexer.ts";
import { parse } from "./parser/index.ts";
import type { Result } from "./result.ts";
import { validate } from "./validate/index.ts";

/**
 * Interprets a Tuff source string as a program of let statements and an expression.
 *
 * @param tuffSource - The Tuff source to interpret.
 * @returns The computed value (a number, or a number array) on success, or an error describing the invalid source.
 * @purpose Entry point of the Tuff interpreter; turns source text into a result.
 */
export function interpretTuff(tuffSource: string): Result<Value> {
  const lexed = lex(tuffSource);
  if (!lexed.ok) {
    return { ok: false, error: formatError(lexed.error) };
  }
  const parsed = parse(lexed.value);
  if (!parsed.ok) {
    return { ok: false, error: formatError(parsed.error) };
  }
  const validated = validate(parsed.value);
  if (!validated.ok) {
    return { ok: false, error: formatError(validated.error) };
  }
  const evaluated = evaluateProgram(validated.value, { bindings: new Map() });
  if (!evaluated.ok) {
    return { ok: false, error: formatError(evaluated.error) };
  }
  return { ok: true, value: evaluated.value };
}
