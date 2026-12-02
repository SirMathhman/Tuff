import { type Result } from "../core/result.ts";
import { invalidSource, type TuffError } from "../core/tuff-error.ts";
import type { Token } from "../lexer/tokenize.ts";
import { isCloser, type Cursor, type ParseExpression, type Scalar, type Scope } from "./cursor.ts";
import { startsStatement, statement } from "./statement.ts";

/**
 * Parses a body: zero or more statements, then a final expression that gives the body its value.
 * The body runs in a new scope that is popped once its final expression has parsed.
 * @param cursor The read position, at the first item of the body.
 * @param parseExpression Parses declared values and the final expression.
 * @param atEnd Reports whether a token ends the body: the closing brace of a block, or the end of the source.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
function body(
  cursor: Cursor,
  parseExpression: ParseExpression,
  atEnd: (token: Token | undefined) => boolean,
): Result<Scalar, TuffError> {
  const scope: Scope = new Map();
  cursor.scopes.push(scope);

  while (startsStatement(cursor)) {
    const done = statement(cursor, scope, parseExpression);
    if (!done.ok) return done;
  }

  const next = cursor.tokens[cursor.index];

  if (atEnd(next)) {
    return invalidSource(
      next?.position ?? cursor.sourceLength,
      "This body ends without a final expression, so it has no value.",
      "Add an expression as the last item, such as a number or a name declared with let.",
    );
  }

  const result = parseExpression(cursor);
  if (!result.ok) return result;
  cursor.scopes.pop();

  const after = cursor.tokens[cursor.index];

  if (after?.kind === "semicolon") {
    return invalidSource(
      after.position,
      'Only let declarations and assignments may come before the final expression, so ";" cannot follow an expression here.',
      'Remove the expression, or declare it with "let name = ...;".',
    );
  }
  return result;
}

/**
 * Parses a braced block: zero or more statements, then a final expression that gives the block its value.
 * @param cursor The read position, just past the opening brace.
 * @param parseExpression Parses declared values and the final expression.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
export function block(cursor: Cursor, parseExpression: ParseExpression): Result<Scalar, TuffError> {
  return body(cursor, parseExpression, (token) => isCloser(token, "}"));
}

/**
 * Parses a whole program: zero or more statements, then a final expression that gives the program its value.
 * @param cursor The read position, at the start of the source.
 * @param parseExpression Parses declared values and the final expression.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
export function program(cursor: Cursor, parseExpression: ParseExpression): Result<Scalar, TuffError> {
  return body(cursor, parseExpression, (token) => token === undefined);
}
