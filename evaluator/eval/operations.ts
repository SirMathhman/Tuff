import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { ChainExpr, CompareExpr, IfExpr, MatchExpr, NegateExpr, NotExpr, Operand } from "../ast/ast.ts";
import { type Evaluate } from "./runtime/env";
import { applyLink, booleanOf, compareScalars, negateValue, sameScalar } from "./runtime/operators";

/**
 * Evaluates a chain of operands joined by operators of one level, left to right.
 * @param expr The chain: a first operand and the links that follow it.
 * @param evaluate Evaluates an operand in the current blocks.
 * @returns Ok with the folded value, or Err describing the failure.
 */
export function chainValue(expr: ChainExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const first = evaluate(expr.first);
  if (!first.ok) return first;
  let value = first.value;

  for (const link of expr.links) {
    const right = evaluate(link.operand);
    if (!right.ok) return right;
    const next = applyLink(value, right.value, link);
    if (!next.ok) return next;
    value = next.value;
  }
  return { ok: true, value };
}

/**
 * Evaluates a conditional: its condition, then only the branch the condition selects.
 * @param expr The conditional.
 * @param evaluate Evaluates an operand in the current blocks.
 * @returns Ok with the selected branch's value, or Err describing the failure.
 */
export function conditionalValue(expr: IfExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const condition = evaluate(expr.condition);
  if (!condition.ok) return condition;
  const selected = booleanOf(condition.value, expr.position, "if");
  if (!selected.ok) return selected;
  return evaluate(selected.value ? expr.then : expr.otherwise);
}

/**
 * Evaluates a match: its scrutinee, then only the body of the first case whose pattern matches.
 * @param expr The match expression.
 * @param evaluate Evaluates an operand in the current blocks.
 * @returns Ok with the chosen body's value, or Err describing the failure.
 */
export function matchValue(expr: MatchExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const scrutinee = evaluate(expr.scrutinee);
  if (!scrutinee.ok) return scrutinee;
  const chosen = expr.cases.find((c) => c.pattern === "_" || sameScalar(c.pattern, scrutinee.value));

  if (chosen === undefined) {
    return internalError(expr.position, {
      message: "No case of the match matches the value.",
      context: `the match at position ${expr.position}`,
      why: "The validator requires a _ case, or both boolean cases, so every value should match; this means the AST is inconsistent.",
      fix: "Add a case with _ to the match.",
    });
  }
  return evaluate(chosen.body);
}

/**
 * Evaluates a comparison: both operands, then the comparison itself.
 * @param expr The comparison.
 * @param evaluate Evaluates an operand in the current blocks.
 * @returns Ok with the boolean, or Err describing the failure.
 */
export function comparedValue(expr: CompareExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const left = evaluate(expr.left);
  if (!left.ok) return left;
  const right = evaluate(expr.right);
  if (!right.ok) return right;
  return compareScalars(left.value, right.value, expr.op, expr.position);
}

/**
 * Evaluates a negation of a number, which keeps the operand's type.
 * @param expr The negation.
 * @param evaluate Evaluates an operand in the current blocks.
 * @returns Ok with the negated value, or Err if it is outside the operand's range.
 */
export function negatedValue(expr: NegateExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const inner = evaluate(expr.operand);
  if (!inner.ok) return inner;
  return negateValue(inner.value, expr.position);
}

/**
 * Evaluates a logical negation of a boolean.
 * @param expr The negation.
 * @param evaluate Evaluates an operand in the current blocks.
 * @returns Ok with the negated boolean, or Err if the operand is not a boolean.
 */
export function notValue(expr: NotExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const inner = evaluate(expr.operand);
  if (!inner.ok) return inner;
  const boolean = booleanOf(inner.value, expr.position, "!");
  if (!boolean.ok) return boolean;
  return { ok: true, value: !boolean.value };
}
