import type { Expression, Term } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Token } from "./lexer.ts";
import type { Result } from "./result.ts";

/**
 * Parses a token stream into a Tuff expression.
 *
 * @param tokens - The token stream produced by {@link lex}.
 * @returns The parsed expression on success, or a parse diagnostic on the first grammar violation.
 * @purpose Builds the AST for the grammar `expression := INT (('+' | '-') INT)*`.
 */
export function parse(tokens: Token[]): Result<Expression, TuffError> {
  let i = 0;
  const first = tokens[i];
  if (first.type !== "INT") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected an integer literal",
        position: first.position,
      },
    };
  }
  const terms: Term[] = [{ op: "+", value: Number(first.value) }];
  i += 1;
  while (tokens[i].type === "PLUS" || tokens[i].type === "MINUS") {
    const op = tokens[i].type === "PLUS" ? "+" : "-";
    i += 1;
    const next = tokens[i];
    if (next.type !== "INT") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: `expected an integer literal after '${op}'`,
          position: next.position,
        },
      };
    }
    terms.push({ op, value: Number(next.value) });
    i += 1;
  }
  return { ok: true, value: terms.length === 1 ? { kind: "int", value: terms[0].value } : { kind: "sum", terms } };
}
