import { type Result } from "../../core/result";
import { invalidSource, type TuffError } from "../../core/tuff-error";
import type { Token } from "../../lexer/tokenize";
import type { Body, Statement } from "../ast/ast.ts";
import { describeFound, isCloser, type Cursor, type ParseExpression, type StaticScope, type ValueType } from "./cursor.ts";
import { startsStatement, statement } from "./statement";

/** A parsed body and the type of its final expression. */
export interface ParsedBody {
  /** The statements and final expression. */
  body: Body;
  /** The type the body produces. */
  type: ValueType;
}

/**
 * Parses a body: zero or more statements, then a final expression that gives the body its value.
 * The body runs in a new scope that is popped once its final expression has parsed.
 * @param cursor The read position, at the first item of the body.
 * @param parseExpression Parses declared values and the final expression.
 * @param atEnd Reports whether a token ends the body: the closing brace of a block, or the end of the source.
 * @returns Ok with the parsed body, or Err describing the failure.
 */
function body(
  cursor: Cursor,
  parseExpression: ParseExpression,
  atEnd: (token: Token | undefined) => boolean,
): Result<ParsedBody, TuffError> {
  const scope: StaticScope = new Map();
  cursor.scopes.push(scope);

  const statements: Statement[] = [];

  while (startsStatement(cursor)) {
    const done = statement(cursor, scope, parseExpression);
    if (!done.ok) return done;
    statements.push(done.value);
  }

  const next = cursor.tokens[cursor.index];

  if (atEnd(next)) {
    return invalidSource(next?.position ?? cursor.sourceLength, {
      message: "This body ends without a final expression.",
      context: `${describeFound(next)} where the final expression should be`,
      why: "A body has a value only through its final expression, so a body of statements alone has none.",
      fix: "Add an expression as the last item, such as a number or a name declared with let.",
    });
  }

  const result = parseExpression(cursor);
  if (!result.ok) return result;
  cursor.scopes.pop();

  const after = cursor.tokens[cursor.index];

  if (after?.kind === "semicolon") {
    return invalidSource(after.position, {
      message: 'A ";" follows the final expression of a body.',
      context: `the ";" at position ${after.position}`,
      why: 'Only let declarations and assignments end with ";", and the final expression does not.',
      fix: 'Remove the ";", or declare the value with "let name = ...;" before it.',
    });
  }
  return {
    ok: true,
    value: { body: { statements, result: result.value.expr }, type: result.value.type },
  };
}

/**
 * Parses a braced block: zero or more statements, then a final expression that gives the block its value.
 * @param cursor The read position, just past the opening brace.
 * @param parseExpression Parses declared values and the final expression.
 * @returns Ok with the parsed block, or Err describing the failure.
 */
export function block(cursor: Cursor, parseExpression: ParseExpression): Result<ParsedBody, TuffError> {
  return body(cursor, parseExpression, (token) => isCloser(token, "}"));
}

/**
 * Parses a whole program: zero or more statements, then a final expression that gives the program its value.
 * @param cursor The read position, at the start of the source.
 * @param parseExpression Parses declared values and the final expression.
 * @returns Ok with the parsed program, or Err describing the failure.
 */
export function program(cursor: Cursor, parseExpression: ParseExpression): Result<ParsedBody, TuffError> {
  return body(cursor, parseExpression, (token) => token === undefined);
}
