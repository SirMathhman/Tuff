import { Err, type Result } from "./result.ts";
import type { Diagnostic } from "./diagnostic/diagnostic.ts";
import { createDepthBudget } from "./depth.ts";
import { tokenize } from "./parser/lexer.ts";
import { parse } from "./parser/parser.ts";
import { evaluateProgram } from "./evaluator/evaluator.ts";

/**
 * Tokenizes, parses, and evaluates a Tuff source string.
 * @param tuffSource - The Tuff source code to execute.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function executeTuff(tuffSource: string): Result<number, Diagnostic> {
  const budget = createDepthBudget();
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  if (tokens.value.length === 0) {
    return Err({ message: `Invalid Tuff source: ${JSON.stringify(tuffSource)}` });
  }
  const program = parse(tokens.value, budget);
  if (!program.ok) return program;
  return evaluateProgram(program.value, budget);
}
