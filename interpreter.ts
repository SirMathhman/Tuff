import { evaluateProgram } from "./evaluator/eval/evaluate.ts";
import { parseProgram } from "./evaluator/parse/program.ts";
import { validateProgram } from "./evaluator/validate/program.ts";
import { tokenize } from "./lexer/tokenize.ts";
import type { Result } from "./core/result.ts";
import type { TuffError } from "./core/tuff-error.ts";

/**
 * Interprets Tuff source code: integer arithmetic, booleans, let declarations, blocks, conditionals, loops and matches.
 * The source is parsed into an AST, then validated for names, types and literal division by zero, before any part of it is evaluated.
 * @param tuffSource The Tuff source code.
 * @returns Ok with the resulting exit code, or Err describing the failure.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  const program = parseProgram(tokens.value, tuffSource.length);
  if (!program.ok) return program;
  const valid = validateProgram(program.value);
  if (!valid.ok) return valid;
  return evaluateProgram(program.value);
}
