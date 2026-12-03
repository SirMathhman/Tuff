import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { BracketToken, Token } from "../../../lexer/tokens";
import type { ArrayExpr, Expr } from "../../ast/ast";
import { describeFound, MAX_NESTING, type Cursor, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";

/**
 * Reports a closing square bracket that is missing where an array literal should end.
 * @param token The token found, if any.
 * @param openPosition Zero-based source index of the opening bracket.
 * @returns A failed Result describing the missing bracket.
 */
function missingClose(token: Token | undefined, openPosition: number): Result<never, TuffError> {
  return invalidSource(token?.position ?? openPosition, {
    message: `Expected "]" to close the array literal opened at position ${openPosition}.`,
    context: `${describeFound(token)} where "]" should close the array literal`,
    why: "An array literal is enclosed in square brackets, so the closing bracket is required.",
    fix: 'Add "]" where the array literal should end, and separate array elements with commas.',
  });
}

/**
 * Reports whether the next token closes a square bracket.
 * @param cursor The read position.
 * @returns True if the next token is "]".
 */
function atClose(cursor: Cursor): boolean {
  const token = cursor.tokens[cursor.index];
  return token?.kind === "bracket" && token.bracket === "]";
}

/**
 * Parses the comma-separated elements of an array literal, up to but not including its closing bracket.
 * @param cursor The read position, just past the opening bracket.
 * @param parseExpression Parses each element.
 * @returns Ok with the elements, or Err describing the failure.
 */
function elementsOf(cursor: Cursor, parseExpression: ParseExpression): Result<Expr[], TuffError> {
  const elements: Expr[] = [];
  if (atClose(cursor)) return { ok: true, value: elements };

  for (;;) {
    const element = parseExpression(cursor);
    if (!element.ok) return element;
    elements.push(element.value);
    if (cursor.tokens[cursor.index]?.kind !== "comma") return { ok: true, value: elements };
    cursor.index++;
  }
}

/**
 * Parses an array literal, `[a, b, c]`. An empty literal parses here, and validation reports it.
 * @param cursor The read position, at the opening bracket.
 * @param token The opening bracket token.
 * @param parseExpression Parses each element.
 * @returns Ok with the array literal, or Err describing the failure.
 */
export function arrayOperand(cursor: Cursor, token: BracketToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.index++;
  cursor.depth++;
  const elements = elementsOf(cursor, parseExpression);
  cursor.depth--;
  if (!elements.ok) return elements;
  if (!atClose(cursor)) return missingClose(cursor.tokens[cursor.index], token.position);

  cursor.index++;
  const array: ArrayExpr = { kind: "array", elements: elements.value, position: token.position };
  return { ok: true, value: array };
}
