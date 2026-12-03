import { evaluateProgram } from "./evaluator/eval/evaluate.ts";
import { parseProgram } from "./evaluator/parse/program.ts";
import { validateDivisors } from "./evaluator/validate/divisor.ts";
import { tokenize } from "./lexer/tokenize.ts";
import type { Result } from "./core/result.ts";
import type { TuffError } from "./core/tuff-error.ts";

/**
 * Interprets Tuff source code: integer arithmetic, booleans, let declarations, blocks and conditionals.
 * The source is parsed into an AST, with types checked, before any part of it is evaluated.
 * @param tuffSource The Tuff source code.
 * @returns Ok with the resulting exit code, or Err describing the failure.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  const program = parseProgram(tokens.value, tuffSource.length);
  if (!program.ok) return program;
  const valid = validateDivisors(program.value.body);
  if (!valid.ok) return valid;
  return evaluateProgram(program.value.body);
}
