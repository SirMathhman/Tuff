import { Err, type Result } from "./result.ts";
import type { Diagnostic } from "./diagnostic/diagnostic.ts";
import { createDepthBudget } from "./depth.ts";
import { tokenize } from "./parser/lexer.ts";
import { parse } from "./parser/parser.ts";
import { typecheck } from "./checker/typecheck.ts";
import { borrowCheck } from "./checker/borrow.ts";
import { evaluateProgram, type ExecuteOptions } from "./evaluator/evaluator.ts";

/**
 * Tokenizes, parses, checks, and evaluates a Tuff source string.
 * @param tuffSource - The Tuff source code to execute.
 * @param options - Optional host limits.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function executeTuff(
  tuffSource: string,
  options: ExecuteOptions = {},
): Result<number, Diagnostic> {
  const budget = createDepthBudget();
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  if (tokens.value.length === 0) {
    return Err({ message: `Invalid Tuff source: ${JSON.stringify(tuffSource)}` });
  }
  const program = parse(tokens.value, budget);
  if (!program.ok) return program;
  const graph = typecheck(program.value, budget);
  if (!graph.ok) return graph;
  const borrows = borrowCheck(graph.value);
  if (!borrows.ok) return borrows;
  return evaluateProgram(program.value, options);
}
