import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { CompareToken, LogicToken, OpToken, Token } from "../../lexer/tokenize.ts";
import type { Link } from "../ast/ast.ts";
import { type Cursor, type Typed, type ValueType } from "./cursor.ts";
import { typeMismatch } from "./errors.ts";
import { operand } from "./operand.ts";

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
 * Parses operands joined by one precedence level's operators, checking that every operand has the level's type.
 * @param cursor The read position.
 * @param parseOperand Parses an operand on either side of an operator.
 * @param matches Returns the token if it is an operator of this level.
 * @param required The type the level's operands and result have.
 * @returns Ok with the typed chain, or Err describing the failure.
 */
export function foldLeft(
  cursor: Cursor,
  parseOperand: (cursor: Cursor) => Result<Typed, TuffError>,
  matches: Matcher,
  required: ValueType,
): Result<Typed, TuffError> {
  const first = parseOperand(cursor);
  if (!first.ok) return first;
  const links: Link[] = [];
  let leftType = first.value.type;

  for (;;) {
    const token = matches(cursor.tokens[cursor.index]);
    if (token === undefined) break;
    cursor.index++;

    const right = parseOperand(cursor);
    if (!right.ok) return right;
    if (leftType !== required) return typeMismatch(leftType, required, token.position, token.op);
    if (right.value.type !== required) return typeMismatch(right.value.type, required, token.position, token.op);
    links.push({ op: token.op, position: token.position, operand: right.value.expr });
    leftType = required;
  }

  if (links.length === 0) return first;
  return { ok: true, value: { expr: { kind: "chain", first: first.value.expr, links }, type: required } };
}

/**
 * Parses a run of operands joined by `*` and `/`.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
export function term(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, (next) => operand(next, expression), levelOf("*", "/"), "number");
}

/**
 * Parses terms joined by `+` and `-`.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
export function additive(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, term, levelOf("+", "-"), "number");
}

/**
 * Checks two typed operands of a comparison and builds the comparison.
 * @param left The left operand.
 * @param right The right operand.
 * @param token The comparison operator token.
 * @returns Ok with the boolean comparison, or Err if the operands cannot be compared.
 */
export function compareTyped(left: Typed, right: Typed, token: CompareToken): Result<Typed, TuffError> {
  if (token.op !== "==" && token.op !== "!=") {
    if (left.type !== "number" || right.type !== "number") {
      return invalidSource(token.position, {
        message: `"${token.op}" orders numbers, but one of its operands is a boolean.`,
        context: `the "${token.op}" comparison at position ${token.position}`,
        why: "Ordering compares numbers from smallest to largest, and a boolean has no such order.",
        fix: "Use == or != to compare booleans, or order numbers only.",
      });
    }
  } else if (left.type !== right.type) {
    return invalidSource(token.position, {
      message: `"${token.op}" needs both sides to have the same type, but found a ${left.type} and a ${right.type}.`,
      context: `the "${token.op}" comparison at position ${token.position}`,
      why: "Equality is defined only between two values of the same type, so a number never equals a boolean.",
      fix: "Compare two numbers, or two booleans.",
    });
  }
  return {
    ok: true,
    value: {
      expr: { kind: "compare", left: left.expr, op: token.op, right: right.expr, position: token.position },
      type: "boolean",
    },
  };
}

/**
 * Parses an optional single comparison between two additive expressions.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
export function comparison(cursor: Cursor): Result<Typed, TuffError> {
  const left = additive(cursor);
  if (!left.ok) return left;

  const token = cursor.tokens[cursor.index];
  if (token?.kind !== "compare") return left;
  cursor.index++;

  const right = additive(cursor);
  if (!right.ok) return right;
  return compareTyped(left.value, right.value, token);
}

/**
 * Parses comparisons joined by `&&`.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
export function conjunction(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, comparison, levelOf("&&"), "boolean");
}

/**
 * Parses conjunctions joined by `||`, the lowest-precedence level. This is the full expression parser.
 * @param cursor The read position.
 * @returns Ok with the typed value, or Err describing the failure.
 */
export function expression(cursor: Cursor): Result<Typed, TuffError> {
  return foldLeft(cursor, conjunction, levelOf("||"), "boolean");
}
