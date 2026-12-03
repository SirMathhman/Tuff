import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { BracketToken, IdentifierToken, Token } from "../../../lexer/tokens";
import type { ArrayExpr, Expr, IndexExpr, Statement } from "../../ast/ast";
import { valueAndSemicolon } from "../assignment";
import { describeFound, MAX_NESTING, type Cursor, type ParseExpression } from "../cursor";
import { nestingError } from "../errors";

/**
 * Reports whether the token at an index is an opening square bracket.
 * @param tokens The tokens.
 * @param index Index of the token to check.
 * @returns True if that token is "[".
 */
function isOpeningBracket(tokens: Token[], index: number): boolean {
  const token = tokens[index];
  return token?.kind === "bracket" && token.bracket === "[";
}

/**
 * Reports whether a name at an index is followed by an opening bracket, so it reads an element.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name is indexed.
 */
export function opensIndex(tokens: Token[], index: number): boolean {
  return isOpeningBracket(tokens, index + 1);
}

/**
 * Reports whether a statement starts with an element assignment, `name[index] = ...`: an opening bracket after the name,
 * whose matching closing bracket is followed by `=`.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the statement is an element assignment.
 */
export function startsIndexAssignment(tokens: Token[], index: number): boolean {
  let depth = 0;

  for (let i = index + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== "bracket") continue;
    depth += token.bracket === "[" ? 1 : -1;
    if (depth === 0) return tokens[i + 1]?.kind === "equals";
  }
  return false;
}

/**
 * Reports a closing square bracket that is missing where an index or array literal should end.
 * @param token The token found, if any.
 * @param openPosition Zero-based source index of the opening bracket.
 * @param what What the brackets enclose, for the message.
 * @returns A failed Result describing the missing bracket.
 */
function missingClose(token: Token | undefined, openPosition: number, what: string): Result<never, TuffError> {
  return invalidSource(token?.position ?? openPosition, {
    message: `Expected "]" to close the ${what} opened at position ${openPosition}.`,
    context: `${describeFound(token)} where "]" should close the ${what}`,
    why: "An array literal and an index are enclosed in square brackets, so the closing bracket is required.",
    fix: `Add "]" where the ${what} should end, and separate array elements with commas.`,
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
  if (!atClose(cursor)) return missingClose(cursor.tokens[cursor.index], token.position, "array literal");

  cursor.index++;
  const array: ArrayExpr = { kind: "array", elements: elements.value, position: token.position };
  return { ok: true, value: array };
}

/**
 * Parses an element read, `name[index]`.
 * @param cursor The read position, at the array name.
 * @param token The array name's token.
 * @param parseExpression Parses the index.
 * @returns Ok with the element read, or Err describing the failure.
 */
export function indexOperand(cursor: Cursor, token: IdentifierToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  const open = cursor.tokens[cursor.index + 1]?.position ?? token.position;
  cursor.index += 2;
  cursor.depth++;
  const index = parseExpression(cursor);
  cursor.depth--;
  if (!index.ok) return index;
  if (!atClose(cursor)) return missingClose(cursor.tokens[cursor.index], open, "index");

  cursor.index++;
  const read: IndexExpr = { kind: "index", name: token.name, index: index.value, position: token.position };
  return { ok: true, value: read };
}

/**
 * Parses one element assignment, `name[index] = value;`.
 * @param cursor The read position, at the array name.
 * @param token The array name's token.
 * @param parseExpression Parses the index and the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function indexAssignment(cursor: Cursor, token: IdentifierToken, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const open = cursor.tokens[cursor.index + 1]?.position ?? token.position;
  cursor.index += 2;
  const index = parseExpression(cursor);
  if (!index.ok) return index;
  if (!atClose(cursor)) return missingClose(cursor.tokens[cursor.index], open, "index");

  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    token.name,
    `End the assignment with ";", such as ${token.name}[0] = 1;.`,
  );
  if (!value.ok) return value;
  return { ok: true, value: { kind: "assignIndex", name: token.name, index: index.value, value: value.value, position: token.position } };
}
