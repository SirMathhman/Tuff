import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { IfToken } from "../../lexer/tokenize.ts";
import { type Cursor, describeFound, isCloser, MAX_NESTING, type ParseExpression, type Typed } from "./cursor.ts";
import { nestingError } from "./errors.ts";

/**
 * Parses the parenthesized condition of an `if`, and checks that it is a boolean.
 * @param cursor The read position, just past the `if` keyword.
 * @param token The `if` keyword token.
 * @param parseExpression Parses the condition.
 * @returns Ok with the typed condition, or Err describing the failure.
 */
export function condition(cursor: Cursor, token: IfToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "paren" || open.paren !== "(") {
    return invalidSource(open?.position ?? cursor.sourceLength, {
      message: 'Expected "(" after "if".',
      context: `${describeFound(open)} where the condition should open`,
      why: "The condition of an if must be written in parentheses so it is separated from the branches.",
      fix: "Write the condition in parentheses, such as if (x < 2) 1 else 2.",
    });
  }
  cursor.index++;
  const parsed = parseExpression(cursor);
  if (!parsed.ok) return parsed;

  const close = cursor.tokens[cursor.index];

  if (!isCloser(close, ")")) {
    return invalidSource(close?.position ?? cursor.sourceLength, {
      message: 'Expected ")" to close the condition of "if".',
      context: `${describeFound(close)} where the condition should end`,
      why: "The parentheses around the condition must be closed before the first branch begins.",
      fix: 'Add ")" after the condition, such as if (x < 2) 1 else 2.',
    });
  }
  cursor.index++;

  if (parsed.value.type !== "boolean") {
    return invalidSource(token.position, {
      message: 'The condition of "if" must be a boolean, but it is a number.',
      context: `the "if" at position ${token.position}`,
      why: "A conditional chooses a branch only by a boolean, and a number does not convert to one.",
      fix: "Compare the number to get a boolean, such as if (x != 0) ... else ....",
    });
  }
  return parsed;
}

/**
 * Consumes the `else` keyword that must follow the first branch of an `if`.
 * @param cursor The read position, at the token after the first branch.
 * @param token The `if` keyword token, for the error context.
 * @returns Ok when the else keyword was consumed, or Err if it is missing.
 */
export function expectElse(cursor: Cursor, token: IfToken): Result<null, TuffError> {
  const elseToken = cursor.tokens[cursor.index];

  if (elseToken?.kind !== "else") {
    return invalidSource(elseToken?.position ?? cursor.sourceLength, {
      message: 'Expected "else" after the "if" branch.',
      context: `${describeFound(elseToken)} where "else" should follow the branch of the "if" at position ${token.position}`,
      why: "Every if needs an else branch, so the conditional always has a value.",
      fix: 'Add "else" and a value after the branch, such as if (x < 2) 1 else 2.',
    });
  }
  cursor.index++;
  return { ok: true, value: null };
}

/**
 * Parses the `else` keyword and the branch that follows it.
 * @param cursor The read position, at the token after the first branch.
 * @param token The `if` keyword token, for the error context.
 * @param parseExpression Parses the branch.
 * @returns Ok with the typed else branch, or Err describing the failure.
 */
function elseBranch(cursor: Cursor, token: IfToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  const elseCheck = expectElse(cursor, token);
  if (!elseCheck.ok) return elseCheck;
  return parseExpression(cursor);
}

/**
 * Parses the condition and branches of an `if`: `if (condition) then else otherwise`.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @param parseExpression Parses the condition and each branch.
 * @returns Ok with the conditional's typed value, or Err describing the failure.
 */
export function conditional(cursor: Cursor, token: IfToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  cursor.index++;
  const test = condition(cursor, token, parseExpression);
  if (!test.ok) return test;

  const then = parseExpression(cursor);
  if (!then.ok) return then;

  const otherwise = elseBranch(cursor, token, parseExpression);
  if (!otherwise.ok) return otherwise;

  if (then.value.type !== otherwise.value.type) {
    return invalidSource(token.position, {
      message: `The branches of "if" have different types: a ${then.value.type} and a ${otherwise.value.type}.`,
      context: `the "if" at position ${token.position}`,
      why: "The value of a conditional depends on which branch runs, so both branches must have the same type.",
      fix: "Make both branches produce a number, or both produce a boolean.",
    });
  }
  return {
    ok: true,
    value: {
      expr: {
        kind: "if",
        condition: test.value.expr,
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
