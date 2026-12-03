import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { IfToken, WhileToken } from "../../lexer/tokenize.ts";
import type { BlockStatement, Statement } from "../ast/ast.ts";
import { type Cursor, describeFound, isCloser, MAX_NESTING, type ParseExpression, type Typed } from "./cursor.ts";
import { nestingError } from "./errors.ts";
import { ifShape } from "./lookahead/shape.ts";

/**
 * Parses the parenthesized condition of an `if` or `while`, and checks that it is a boolean.
 * @param cursor The read position, just past the keyword.
 * @param token The `if` or `while` keyword token.
 * @param parseExpression Parses the condition.
 * @returns Ok with the typed condition, or Err describing the failure.
 */
export function condition(cursor: Cursor, token: IfToken | WhileToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "paren" || open.paren !== "(") {
    return invalidSource(open?.position ?? cursor.sourceLength, {
      message: `Expected "(" after "${token.kind}".`,
      context: `${describeFound(open)} where the condition should open`,
      why: `The condition of ${token.kind} must be written in parentheses so it is separated from the rest.`,
      fix: `Write the condition in parentheses, such as ${token.kind} (x < 2).`,
    });
  }
  cursor.index++;
  const parsed = parseExpression(cursor);
  if (!parsed.ok) return parsed;

  const close = cursor.tokens[cursor.index];

  if (!isCloser(close, ")")) {
    return invalidSource(close?.position ?? cursor.sourceLength, {
      message: `Expected ")" to close the condition of "${token.kind}".`,
      context: `${describeFound(close)} where the condition should end`,
      why: "The parentheses around the condition must be closed before the next part begins.",
      fix: `Add ")" after the condition, such as ${token.kind} (x < 2).`,
    });
  }
  cursor.index++;

  if (parsed.value.type !== "boolean") {
    return invalidSource(token.position, {
      message: `The condition of "${token.kind}" must be a boolean, but it is a number.`,
      context: `the "${token.kind}" at position ${token.position}`,
      why: "A condition chooses a path only by a boolean, and a number does not convert to one.",
      fix: `Compare the number to get a boolean, such as ${token.kind} (x != 0).`,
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

/**
 * Parses a while loop: a parenthesized boolean condition, then a block of statements that runs while it holds.
 * @param cursor The read position, at the `while` keyword.
 * @param token The `while` keyword token.
 * @param parseExpression Parses the condition.
 * @param parseBlock Parses the body block, which must start at an opening brace.
 * @returns Ok with the while statement, or Err describing the failure.
 */
export function whileStatement(
  cursor: Cursor,
  token: WhileToken,
  parseExpression: ParseExpression,
  parseBlock: (cursor: Cursor) => Result<BlockStatement, TuffError>,
): Result<Statement, TuffError> {
  cursor.index++;
  const test = condition(cursor, token, parseExpression);
  if (!test.ok) return test;

  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "brace" || open.brace !== "{") {
    return invalidSource(open?.position ?? cursor.sourceLength, {
      message: 'Expected "{" to start the body of "while".',
      context: `${describeFound(open)} where the loop body should open`,
      why: "The body of a while is a block of statements that runs on each iteration.",
      fix: "Write the body in braces after the condition, such as while (x < 2) { x += 1; }.",
    });
  }
  const body = parseBlock(cursor);
  if (!body.ok) return body;
  return { ok: true, value: { kind: "while", condition: test.value.expr, body: body.value, position: token.position } };
}

/**
 * Parses an `if` statement whose two branches are statement blocks. It runs one block and produces no value.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @param parseExpression Parses the condition and the statements inside the blocks.
 * @param parseBlock
 * @returns Ok with the if statement, or Err if its branches are mixed or malformed.
 */
export function ifStatement(
  cursor: Cursor,
  token: IfToken,
  parseExpression: ParseExpression,
  parseBlock: (cursor: Cursor) => Result<BlockStatement, TuffError>,
): Result<Statement, TuffError> {
  const shape = ifShape(cursor.tokens, cursor.index);

  if (shape === "elseIf") {
    return invalidSource(token.position, {
      message: 'An "else if" chain cannot be a statement.',
      context: `the "if" at position ${token.position}, whose else branch is another "if"`,
      why: "A statement if needs both branches to be statement blocks, and an else if makes its else branch an if.",
      fix: 'Write the else branch as a block in braces that ends with ";", such as else { x = 2; }.',
    });
  }

  if (shape === "mixed") {
    return invalidSource(token.position, {
      message: 'The branches of "if" mix a statement block with an expression.',
      context: `the "if" at position ${token.position}, whose branches are a statement block and an expression`,
      why: "An if used as a statement produces no value, so an expression branch would have its value thrown away.",
      fix: 'Make both branches statement blocks that end with ";", or make both branches expressions without a block statement.',
    });
  }
  cursor.index++;
  const test = condition(cursor, token, parseExpression);
  if (!test.ok) return test;

  const then = parseBlock(cursor);
  if (!then.ok) return then;

  const elseCheck = expectElse(cursor, token);
  if (!elseCheck.ok) return elseCheck;

  const otherwise = parseBlock(cursor);
  if (!otherwise.ok) return otherwise;

  return {
    ok: true,
    value: {
      kind: "if",
      condition: test.value.expr,
      then: then.value,
      otherwise: otherwise.value,
      position: token.position,
    },
  };
}

