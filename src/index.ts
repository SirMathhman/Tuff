import { Err, type Result } from "./result.ts";
import type { Diagnostic } from "./diagnostic/diagnostic.ts";
import { tokenize } from "./parser/lexer.ts";
import { Parser } from "./parser/parser.ts";
import { evaluate } from "./evaluator/evaluator.ts";

export function executeTuff(tuffSource: string): Result<number, Diagnostic> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  if (tokens.value.length === 0) {
    return Err({ message: `Invalid Tuff source: ${JSON.stringify(tuffSource)}` });
  }
  const ast = new Parser(tokens.value).parse();
  if (!ast.ok) return ast;
  return evaluate(ast.value);
}
