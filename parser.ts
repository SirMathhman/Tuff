import type { Expression, IntLiteral } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Token } from "./lexer.ts";
import type { Result } from "./result.ts";

/**
 * Parses a token stream into a Tuff expression.
 *
 * @param tokens - The token stream produced by {@link lex}.
 * @returns The parsed expression on success, or a parse diagnostic on the first grammar violation.
 * @purpose Builds the AST for the grammar `expression := INT ('+' INT)*`.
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
  const terms: IntLiteral[] = [intAt(tokens, i)];
  i += 1;
  while (tokens[i].type === "PLUS") {
    i += 1;
    const next = tokens[i];
    if (next.type !== "INT") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected an integer literal after '+'",
          position: next.position,
        },
      };
    }
    terms.push(intAt(tokens, i));
    i += 1;
  }
  return { ok: true, value: terms.length === 1 ? terms[0] : { kind: "sum", terms } };
}

/**
 * Builds an integer literal node from the INT token at an index.
 *
 * @param tokens - The token stream.
 * @param i - The index of the INT token.
 * @returns The integer literal node.
 * @purpose Converts a lexical INT token into its AST node.
 */
function intAt(tokens: Token[], i: number): IntLiteral {
  return { kind: "int", value: Number(tokens[i].value) };
}
