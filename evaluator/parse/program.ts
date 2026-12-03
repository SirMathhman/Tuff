import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { Token } from "../../lexer/tokens.ts";
import type { Body, LiteralExpr } from "../ast/ast.ts";
import { type Cursor } from "./base/cursor";
import { expression } from "./expression.ts";
import { program } from "./operands/block";
import { parseStatements } from "./operands/statement";

/**
 * Parses a whole program into a body, and rejects any tokens that follow the final expression.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the parsed program, or Err describing the failure.
 */
export function parseProgram(tokens: Token[], sourceLength: number): Result<Body, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0 };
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

/**
 * Parses a module: statements only, or statements and then a final expression. A module without a final expression gives the
 * value 0, since the module is read for its exports rather than its value.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the parsed module, or Err describing the failure.
 */
export function parseModule(tokens: Token[], sourceLength: number): Result<Body, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0 };
  const statements = parseStatements(cursor, expression);
  if (!statements.ok) return statements;
  if (cursor.index < tokens.length) return parseProgram(tokens, sourceLength);
  const none: LiteralExpr = { kind: "literal", value: { value: 0, type: "Int" }, position: sourceLength };
  return { ok: true, value: { statements: statements.value, result: none } };
}
