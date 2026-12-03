import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { ChainExpr, CompareExpr, Expr, IfExpr, LinkOp, LiteralExpr, NegateExpr, NotExpr } from "../../ast/ast.ts";
import { commonType, fits, rangeOf } from "../../ast/numeric.ts";
import { checkCondition } from "../base/condition.ts";
import { literalOutOfRange, negatedBoolean, noSharedType, typeMismatch } from "../base/errors";
import { kindOf, type Scopes, type ValueType } from "../base/scope";

/**
 * Reports the type that an operator gives two operands: booleans for && and ||, and a shared number type for arithmetic.
 * @param left The type so far.
 * @param right The type of the operand after the operator.
 * @param op The operator.
 * @param position Zero-based source index of the operator.
 * @returns Ok with the result type, or Err if the operands do not fit the operator.
 */
export function combine(left: ValueType, right: ValueType, op: LinkOp, position: number): Result<ValueType, TuffError> {
  if (op === "&&" || op === "||") {
    if (left !== "boolean") return typeMismatch(left, "boolean", position, op);
    if (right !== "boolean") return typeMismatch(right, "boolean", position, op);
    return { ok: true, value: "boolean" };
  }
  if (left === "boolean") return typeMismatch(left, "number", position, op);
  if (right === "boolean") return typeMismatch(right, "number", position, op);

  const shared = commonType(left, right);
  if (shared === undefined) return noSharedType(left, right, position, op);
  return { ok: true, value: shared };
}

/**
 * Checks a comparison: ordering needs numbers, and equality needs both sides of one kind.
 * @param expr The comparison.
 * @param scopes The enclosing blocks.
 * @param check Checks each operand.
 * @returns Ok with the boolean type, or Err if the operands cannot be compared.
 */
export function compareType(expr: CompareExpr, scopes: Scopes, check: (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>): Result<ValueType, TuffError> {
  const left = check(expr.left, scopes);
  if (!left.ok) return left;
  const right = check(expr.right, scopes);
  if (!right.ok) return right;

  if (expr.op !== "==" && expr.op !== "!=") {
    if (left.value === "boolean" || right.value === "boolean") {
      return invalidSource(expr.position, {
        message: `"${expr.op}" orders numbers, but one of its operands is a boolean.`,
        context: `the "${expr.op}" comparison at position ${expr.position}`,
        why: "Ordering compares numbers from smallest to largest, and a boolean has no such order.",
        fix: "Use == or != to compare booleans, or order numbers only.",
      });
    }
  } else if (kindOf(left.value) !== kindOf(right.value)) {
    return invalidSource(expr.position, {
      message: `"${expr.op}" needs both sides to have the same type, but found a ${kindOf(left.value)} and a ${kindOf(right.value)}.`,
      context: `the "${expr.op}" comparison at position ${expr.position}`,
      why: "Equality is defined only between two values of the same kind, so a number never equals a boolean.",
      fix: "Compare two numbers, or two booleans.",
    });
  }

  if (left.value !== "boolean" && right.value !== "boolean" && commonType(left.value, right.value) === undefined) {
    return noSharedType(left.value, right.value, expr.position, expr.op);
  }
  return { ok: true, value: "boolean" };
}

/**
 * Checks a chain of operands joined by one level's operators, left to right.
 * @param expr The chain.
 * @param scopes The enclosing blocks.
 * @param check Checks each operand.
 * @returns Ok with the chain's type, or Err at the first operand of the wrong kind.
 */
export function chainType(expr: ChainExpr, scopes: Scopes, check: (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>): Result<ValueType, TuffError> {
  const first = check(expr.first, scopes);
  if (!first.ok) return first;
  let leftType = first.value;

  for (const link of expr.links) {
    const right = check(link.operand, scopes);
    if (!right.ok) return right;
    const next = combine(leftType, right.value, link.op, link.position);
    if (!next.ok) return next;
    leftType = next.value;
  }
  return { ok: true, value: leftType };
}

/**
 * Checks a negation: its operand must be a boolean.
 * @param expr The negation.
 * @param scopes The enclosing blocks.
 * @param check Checks the operand.
 * @returns Ok with the boolean type, or Err if the operand is a number.
 */
export function notType(expr: NotExpr, scopes: Scopes, check: (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>): Result<ValueType, TuffError> {
  const inner = check(expr.operand, scopes);
  if (!inner.ok) return inner;
  if (inner.value !== "boolean") return typeMismatch(inner.value, "boolean", expr.position, "!");
  return { ok: true, value: "boolean" };
}

/**
 * Checks a negation of a number: the operand must be a number, and the result keeps its type.
 * @param expr The negation.
 * @param scopes The enclosing blocks.
 * @param check Checks the operand.
 * @returns Ok with the operand's type, or Err if the operand is a boolean.
 */
export function negateType(expr: NegateExpr, scopes: Scopes, check: (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>): Result<ValueType, TuffError> {
  if (expr.operand.kind === "literal" && typeof expr.operand.value !== "boolean") return negatedLiteral(expr, expr.operand);
  const inner = check(expr.operand, scopes);
  if (!inner.ok) return inner;
  if (inner.value === "boolean") return negatedBoolean(expr.position);
  return { ok: true, value: inner.value };
}

/**
 * Checks a minus sign applied to a number literal. The literal is checked as the negative number it denotes, so -128I8 is
 * valid even though 128I8 is not.
 * @param expr The negation.
 * @param literal The number literal under the minus sign.
 * @returns Ok with the literal's type, or Err if the negative value is outside the type's range.
 */
export function negatedLiteral(expr: NegateExpr, literal: LiteralExpr): Result<ValueType, TuffError> {
  if (typeof literal.value === "boolean") return negatedBoolean(expr.position);
  const { type } = literal.value;
  const value = 0 - literal.value.value;

  if (!fits(type, value)) {
    const range = rangeOf(type);
    return literalOutOfRange(literal.position, value, type, range.min, range.max);
  }
  return { ok: true, value: type };
}

/**
 * Checks a conditional: a boolean condition, and two branches that share a type.
 * @param expr The conditional.
 * @param scopes The enclosing blocks.
 * @param check Checks the condition and branches.
 * @returns Ok with the shared branch type, or Err describing the failure.
 */
export function ifType(expr: IfExpr, scopes: Scopes, check: (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>): Result<ValueType, TuffError> {
  const test = checkCondition(expr.condition, "if", expr.position, scopes, check);
  if (!test.ok) return test;
  const then = check(expr.then, scopes);
  if (!then.ok) return then;
  const otherwise = check(expr.otherwise, scopes);
  if (!otherwise.ok) return otherwise;

  if (kindOf(then.value) !== kindOf(otherwise.value)) {
    return invalidSource(expr.position, {
      message: `The branches of "if" have different types: a ${kindOf(then.value)} and a ${kindOf(otherwise.value)}.`,
      context: `the "if" at position ${expr.position}`,
      why: "The value of a conditional depends on which branch runs, so both branches must have the same type.",
      fix: "Make both branches produce a number, or both produce a boolean.",
    });
  }
  if (then.value === "boolean" || otherwise.value === "boolean") return { ok: true, value: "boolean" };
  const shared = commonType(then.value, otherwise.value);
  if (shared === undefined) return noSharedType(then.value, otherwise.value, expr.position, "if");
  return { ok: true, value: shared };
}

