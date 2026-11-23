import {
  ok,
  type ErrorWhere,
  type Result,
  type TuffError,
} from "../../errors.ts";
import {
  type CompareOp,
  type Expr,
} from "../../ast.ts";
import {
  type Scope,
  type Value,
  isInteger,
  typeName,
  asNumber,
} from "../values.ts";
import { numericCompare } from "./operators.ts";
import { typeMismatchAt } from "../../error-builders.ts";
import { type EvalRule } from "../bindings.ts";

// Sized integers compare only with a value of their own type.
/**
 * Compares two sized integers of one type.
 * @param op - The value to use.
 * @param left - The value to use.
 * @param right - The value to use.
 * @param where - The value to use.
 * @returns The value, or the first error.
 */
export function compareIntegers(
  op: CompareOp,
  left: Value,
  right: Value,
  where: ErrorWhere,
): Result<Value, TuffError> {
  if (!isInteger(left) || !isInteger(right) || left.type !== right.type) {
    return typeMismatchAt(where, typeName(left), typeName(right));
  }

  if (op === "==" || op === "!=") {
    const equal = left.value === right.value;

    return ok(op === "==" ? equal : !equal);
  }

  return ok(numericCompare(op, left.value, right.value));
}

/**
 * Compares two values of one type with a comparison operator.
 * @param op - The value to use.
 * @param left - The value to use.
 * @param right - The value to use.
 * @param where - The value to use.
 * @returns The value, or the first error.
 */
export function compare(
  op: CompareOp,
  left: Value,
  right: Value,
  where: ErrorWhere,
): Result<Value, TuffError> {
  if (isInteger(left) || isInteger(right)) {
    return compareIntegers(op, left, right, where);
  }

  if (typeof left === "object" || typeof right === "object") {
    return typeMismatchAt(
      where,
      "a number, boolean, or string",
      typeName(typeof left === "object" ? left : right),
    );
  }

  if (op === "==" || op === "!=") {
    if (typeof left !== typeof right) {
      return typeMismatchAt(where, typeName(left), typeName(right));
    }

    const equal = left === right;

    return ok(op === "==" ? equal : !equal);
  }

  const a = asNumber(left, where);

  if (!a.ok) {
    return a;
  }

  const b = asNumber(right, where);

  if (!b.ok) {
    return b;
  }

  return ok(numericCompare(op, a.value, b.value));
}

/**
 * Evaluates two operands in order.
 * @param left - The value to use.
 * @param right - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluatePair(
  left: Expr,
  right: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<[Value, Value], TuffError> {
  const leftValue = evaluateRule(left, scope);

  if (!leftValue.ok) {
    return leftValue;
  }

  const rightValue = evaluateRule(right, scope);

  if (!rightValue.ok) {
    return rightValue;
  }

  return ok([leftValue.value, rightValue.value]);
}

/**
 * Evaluates a comparison expression.
 * @param op - The value to use.
 * @param left - The value to use.
 * @param right - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateCompare(
  op: CompareOp,
  left: Expr,
  right: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const pair = evaluatePair(left, right, scope, evaluateRule);

  if (!pair.ok) {
    return pair;
  }

  return compare(op, pair.value[0], pair.value[1], where);
}
