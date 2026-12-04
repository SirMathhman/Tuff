import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { IdentifierToken } from "../../../lexer/tokens.ts";
import type { CallArg, CallExpr, Expr } from "../../ast/ast.ts";
import type { NameScope } from "../../ast/atoms.ts";
import { describeFound, isCloser, MAX_NESTING, type Cursor, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";
import { reference } from "../base/reference";
import { startsInvocation } from "../lookahead/starts.ts";

/**
 * Parses one argument: a reference if it starts with `&`, otherwise an expression.
 * @param cursor The read position, at the first token of the argument.
 * @param parseExpression Parses an expression argument.
 * @returns Ok with the argument, or Err describing the failure.
 */
function argument(cursor: Cursor, parseExpression: ParseExpression): Result<CallArg, TuffError> {
  if (cursor.tokens[cursor.index]?.kind === "ampersand") return reference(cursor);
  return parseExpression(cursor);
}

/**
 * Parses the comma-separated arguments of a call, up to but not including the closing parenthesis.
 * @param cursor The read position, just past the opening parenthesis.
 * @param parseExpression Parses each expression argument.
 * @returns Ok with the arguments, or Err describing the failure.
 */
function argumentList(cursor: Cursor, parseExpression: ParseExpression): Result<CallArg[], TuffError> {
  const args: CallArg[] = [];
  if (isCloser(cursor.tokens[cursor.index], ")")) return { ok: true, value: args };

  for (;;) {
    const arg = argument(cursor, parseExpression);
    if (!arg.ok) return arg;
    args.push(arg.value);
    if (cursor.tokens[cursor.index]?.kind !== "comma") return { ok: true, value: args };
    cursor.index++;
  }
}

/**
 * Parses the parenthesized arguments of a call, at its opening parenthesis. A call of a function another call returns has an empty
 * name, and its messages describe that function instead.
 * @param cursor The read position, at the opening parenthesis.
 * @param name The function's name, or empty for a call of the function another call returns.
 * @param position Zero-based source index of the call's name.
 * @param scope How the name is written: a plain name, or this.name.
 * @param parseExpression Parses each expression argument.
 * @returns Ok with the call, or Err describing the failure.
 */
export function callArguments(cursor: Cursor, name: string, position: number, scope: NameScope, parseExpression: ParseExpression): Result<CallExpr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(position);
  cursor.index++;
  cursor.depth++;
  const args = argumentList(cursor, parseExpression);
  cursor.depth--;
  if (!args.ok) return args;

  if (!isCloser(cursor.tokens[cursor.index], ")")) {
    const found = cursor.tokens[cursor.index];
    const label = name === "" ? "the function being called" : name;
    const example = name === "" ? "(3, 4)" : `${name}(3, 4)`;
    return invalidSource(found?.position ?? cursor.sourceLength, {
      message: `Expected ")" to close the call to "${label}".`,
      context: `${describeFound(found)} where ")" should close the arguments`,
      why: "A call lists its arguments in parentheses, separated by commas, so the closing parenthesis is required after the last argument.",
      fix: `Write ")" after the arguments, separating them with commas, such as ${example}.`,
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "call", name, args: args.value, position, scope } };
}

/**
 * Parses a call, `name(arg, ...)`, after the name has been read.
 * @param cursor The read position, at the name.
 * @param nameToken The function's name token.
 * @param parseExpression Parses each expression argument.
 * @param scope How the name is written: a plain name, or this.name.
 * @returns Ok with the call, or Err describing the failure.
 */
export function callOperand(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression, scope: NameScope): Result<Expr, TuffError> {
  cursor.index++;
  return callArguments(cursor, nameToken.name, nameToken.position, scope, parseExpression);
}

/**
 * Parses further calls of the function value that a call returns, `name(a)(b)`, at each opening parenthesis after the first call.
 * Each call records the call before it as its callee, so the function is the value that call returns.
 * @param cursor The read position, at the opening parenthesis of the next call.
 * @param first The first call.
 * @param position Zero-based source index of the first call's name.
 * @param parseExpression Parses each expression argument.
 * @returns Ok with the last call, or Err describing the failure.
 */
export function invokedCall(cursor: Cursor, first: Expr, position: number, parseExpression: ParseExpression): Result<Expr, TuffError> {
  let current = first;

  while (startsInvocation(cursor.tokens, cursor.index)) {
    const next = callArguments(cursor, "", position, "visible", parseExpression);
    if (!next.ok) return next;
    current = { ...next.value, callee: current };
  }
  return { ok: true, value: current };
}
