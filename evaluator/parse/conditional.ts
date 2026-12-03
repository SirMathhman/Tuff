import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { IfToken } from "../../lexer/tokenize.ts";
import { type Cursor, describeFound, isCloser, MAX_NESTING, type ParseExpression, type Typed } from "./cursor.ts";
import { nestingError } from "./errors.ts";

/**
 * Parses the condition and branches of an `if`: `if (condition) then else otherwise`.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @param parseExpression Parses the condition and each branch.
 * @returns Ok with the conditional's typed value, or Err describing the failure.
 */
export function conditional(cursor: Cursor, token: IfToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  cursor.index++;
  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "paren" || open.paren !== "(") {
    return invalidSource(
      open?.position ?? cursor.sourceLength,
      `Expected "(" after "if", but found ${describeFound(open)}.`,
      "Write the condition in parentheses, such as if (x < 2) 1 else 2.",
    );
  }
  cursor.index++;
  const condition = parseExpression(cursor);
  if (!condition.ok) return condition;

  const close = cursor.tokens[cursor.index];

  if (!isCloser(close, ")")) {
    return invalidSource(
      close?.position ?? cursor.sourceLength,
      `Expected ")" to close the condition of "if", but found ${describeFound(close)}.`,
      'Add ")" after the condition, such as if (x < 2) 1 else 2.',
    );
  }
  cursor.index++;

  if (condition.value.type !== "boolean") {
    return invalidSource(
      token.position,
      'The condition of "if" must be a boolean, but it is a number.',
      "Compare the number to get a boolean, such as if (x != 0) ... else ....",
    );
  }

  const then = parseExpression(cursor);
  if (!then.ok) return then;

  const elseToken = cursor.tokens[cursor.index];

  if (elseToken?.kind !== "else") {
    return invalidSource(
      elseToken?.position ?? cursor.sourceLength,
      `Expected "else" after the "if" branch, but found ${describeFound(elseToken)}.`,
      'Add "else" and a value after the branch, such as if (x < 2) 1 else 2.',
    );
  }
  cursor.index++;

  const otherwise = parseExpression(cursor);
  if (!otherwise.ok) return otherwise;

  if (then.value.type !== otherwise.value.type) {
    return invalidSource(
      token.position,
      `The branches of "if" have different types: a ${then.value.type} and a ${otherwise.value.type}.`,
      "Make both branches produce a number, or both produce a boolean.",
    );
  }
  return {
    ok: true,
    value: {
      expr: {
        kind: "if",
        condition: condition.value.expr,
        then: then.value.expr,
        otherwise: otherwise.value.expr,
        position: token.position,
      },
      type: then.value.type,
    },
  };
}

/**
 * Parses an `if` in operand position, counting it toward the nesting limit.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @param parseExpression Parses the condition and each branch.
 * @returns Ok with the conditional's typed value, or Err describing the failure.
 */
export function ifOperand(cursor: Cursor, token: IfToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.depth++;
  const result = conditional(cursor, token, parseExpression);
  cursor.depth--;
  return result;
}
