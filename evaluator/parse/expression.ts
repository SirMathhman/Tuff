import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { LogicToken, OpToken, Token } from "../../lexer/tokens.ts";
import type { Expr, Link } from "../ast/ast.ts";
import { type Cursor } from "./base/cursor";
import { operand } from "./operands/operand";

/** Returns the operator token if it belongs to one precedence level, or undefined. */
type Matcher = (token: Token | undefined) => OpToken | LogicToken | undefined;

/**
 * Builds a matcher for the operators of one precedence level.
 * @param ops The operators that belong to the level.
 * @returns A matcher that returns the token if its operator is one of ops, or undefined.
 */
export function levelOf(...ops: string[]): Matcher {
  return (token) => {
    if (token?.kind !== "op" && token?.kind !== "logic") return undefined;
    return ops.includes(token.op) ? token : undefined;
  };
}

/**
 * Parses operands joined by one precedence level's operators, left to right, into one chain.
 * @param cursor The read position.
 * @param parseOperand Parses an operand on either side of an operator.
 * @param matches Returns the token if it is an operator of this level.
 * @returns Ok with the expression, or Err describing the failure.
 */
export function foldLeft(cursor: Cursor, parseOperand: (cursor: Cursor) => Result<Expr, TuffError>, matches: Matcher): Result<Expr, TuffError> {
  const first = parseOperand(cursor);
  if (!first.ok) return first;
  const links: Link[] = [];

  for (;;) {
    const token = matches(cursor.tokens[cursor.index]);
    if (token === undefined) break;
    cursor.index++;

    const right = parseOperand(cursor);
    if (!right.ok) return right;
    links.push({ op: token.op, position: token.position, operand: right.value });
  }

  if (links.length === 0) return first;
  return { ok: true, value: { kind: "chain", first: first.value, links } };
}

/**
 * Parses a run of operands joined by `*` and `/`.
 * @param cursor The read position.
 * @returns Ok with the expression, or Err describing the failure.
 */
export function term(cursor: Cursor): Result<Expr, TuffError> {
  return foldLeft(cursor, (next) => operand(next, expression), levelOf("*", "/"));
}

/**
 * Parses terms joined by `+` and `-`.
 * @param cursor The read position.
 * @returns Ok with the expression, or Err describing the failure.
 */
export function additive(cursor: Cursor): Result<Expr, TuffError> {
  return foldLeft(cursor, term, levelOf("+", "-"));
}

/**
 * Parses an optional single comparison between two additive expressions.
 * @param cursor The read position.
 * @returns Ok with the expression, or Err describing the failure.
 */
export function comparison(cursor: Cursor): Result<Expr, TuffError> {
  const left = additive(cursor);
  if (!left.ok) return left;

  const token = cursor.tokens[cursor.index];
  if (token?.kind !== "compare") return left;
  cursor.index++;

  const right = additive(cursor);
  if (!right.ok) return right;
  return {
    ok: true,
    value: { kind: "compare", left: left.value, op: token.op, right: right.value, position: token.position },
  };
}

/**
 * Parses comparisons joined by `&&`.
 * @param cursor The read position.
 * @returns Ok with the expression, or Err describing the failure.
 */
export function conjunction(cursor: Cursor): Result<Expr, TuffError> {
  return foldLeft(cursor, comparison, levelOf("&&"));
}

/**
 * Parses conjunctions joined by `||`, the lowest-precedence level. This is the full expression parser.
 * @param cursor The read position.
 * @returns Ok with the expression, or Err describing the failure.
 */
export function expression(cursor: Cursor): Result<Expr, TuffError> {
  return foldLeft(cursor, conjunction, levelOf("||"));
}
