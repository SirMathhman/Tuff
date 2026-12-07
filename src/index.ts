import { Err, type Result } from "./result.ts";
import { diagnostic, type Diagnostic, type DiagnosticCode } from "./diagnostic/diagnostic.ts";
import { createDepthBudget } from "./depth.ts";
import { tokenize } from "./parser/lexer.ts";
import { parse } from "./parser/parser.ts";
import { typecheck } from "./checker/typecheck.ts";
import { borrowCheck } from "./checker/borrow.ts";
import { evaluateProgram, type ExecuteOptions } from "./evaluator/evaluator.ts";

/**
 * Marks a failure with the stage that produced it.
 * @param code - The stage.
 * @param result - A stage's result.
 * @returns The result, with the code on its diagnostic if it failed.
 */
function tag<T>(code: DiagnosticCode, result: Result<T, Diagnostic>): Result<T, Diagnostic> {
  return result.ok ? result : Err({ ...result.error, code });
}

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
  if (!tokens.ok) return tag("syntax", tokens);
  if (tokens.value.length === 0) {
    const span = { start: 0, end: tuffSource.length };
    return tag(
      "syntax",
      Err(
        diagnostic(
          `Invalid Tuff source: ${JSON.stringify(tuffSource)}`,
          "it contains no statements",
          "provide at least one statement or expression",
          span,
        ),
      ),
    );
  }
  const program = parse(tokens.value, budget);
  if (!program.ok) return tag("syntax", program);
  const checked = typecheck(program.value, budget);
  if (!checked.ok) return tag("type", checked);
  const borrows = borrowCheck(checked.value.graph);
  if (!borrows.ok) return tag("borrow", borrows);
  return tag(
    "runtime",
    evaluateProgram(program.value, options, checked.value.folded, checked.value.functions),
  );
}
