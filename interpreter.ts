import { evaluate } from "./evaluator/evaluate.ts";
import { tokenize } from "./lexer/tokenize.ts";
import type { Result } from "./core/result.ts";
import type { TuffError } from "./core/tuff-error.ts";

/**
 * Interprets Tuff source code: integer arithmetic with +, -, *, and /.
 * @param tuffSource The Tuff source code.
 * @returns Ok with the resulting exit code, or Err describing the failure.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  return evaluate(tokens.value, tuffSource.length);
}
