import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { IdentifierToken, Token } from "../../../lexer/tokens.ts";
import type { CallArg, CallExpr, Expr } from "../../ast/ast.ts";
import type { NameScope } from "../../ast/atoms.ts";
import { describeFound, isCloser, MAX_NESTING, type Cursor, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";
import { reference } from "../base/reference";

/**
 * Reports whether a name is followed by an opening parenthesis, which starts a call.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name starts a call.
 */
export function startsCall(tokens: Token[], index: number): boolean {
  const next = tokens[index + 1];
  return next?.kind === "paren" && next.paren === "(";
}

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
 * Parses a call, `name(arg, ...)`, after the name has been read.
 * @param cursor The read position, at the name.
 * @param nameToken The function's name token.
 * @param parseExpression Parses each expression argument.
 * @param scope How the name is written: a plain name, or this.name.
 * @returns Ok with the call, or Err describing the failure.
 */
export function callOperand(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression, scope: NameScope): Result<Expr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(nameToken.position);
  cursor.index += 2;
  cursor.depth++;
  const args = argumentList(cursor, parseExpression);
  cursor.depth--;
  if (!args.ok) return args;

  if (!isCloser(cursor.tokens[cursor.index], ")")) {
    const found = cursor.tokens[cursor.index];
    return invalidSource(found?.position ?? cursor.sourceLength, {
      message: `Expected ")" to close the call to "${nameToken.name}".`,
      context: `${describeFound(found)} where ")" should close the arguments`,
      why: "A call lists its arguments in parentheses, separated by commas, so the closing parenthesis is required after the last argument.",
      fix: `Write ")" after the arguments, separating them with commas, such as ${nameToken.name}(3, 4).`,
    });
  }
  cursor.index++;
  const call: CallExpr = { kind: "call", name: nameToken.name, args: args.value, position: nameToken.position, scope };
  return { ok: true, value: call };
}
