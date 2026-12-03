import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { Token } from "../../lexer/tokenize.ts";
import { program, type ParsedBody } from "./block.ts";
import { type Cursor } from "./cursor.ts";
import { expression } from "./expression.ts";

/**
 * Parses a whole program into a typed body, and rejects any tokens that follow the final expression.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the parsed program, or Err describing the failure.
 */
export function parseProgram(tokens: Token[], sourceLength: number): Result<ParsedBody, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0, scopes: [] };
  const result = program(cursor, expression);
  if (!result.ok) return result;
  const leftover = tokens[cursor.index];

  if (leftover) {
    return invalidSource(leftover.position, {
      message: "This token follows a complete expression.",
      context: `the token at position ${leftover.position}`,
      why: "The source is one expression, so a token after it has nothing to combine with.",
      fix: "Remove the token, or add the operator or group that should combine with it.",
    });
  }
  return result;
}
