import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import { declaredOf } from "../ast/annotation.ts";
import type { IsExpr, Operand } from "../ast/ast.ts";
import { isNum } from "../ast/atoms.ts";
import { fits } from "../ast/numeric.ts";
import { type Evaluate } from "./runtime/env.ts";

/**
 * Evaluates a type test: a number is true when it lies within the range of the number type named, and a boolean is true when
 * the name is Bool. Any other pairing is false.
 * @param expr The type test.
 * @param evaluate Evaluates the operand.
 * @returns Ok with the boolean, or Err describing the failure.
 */
export function isValue(expr: IsExpr, evaluate: Evaluate): Result<Operand, TuffError> {
  const operand = evaluate(expr.operand);
  if (!operand.ok) return operand;

  const target = declaredOf(expr.target.name);

  if (target === undefined) {
    return internalError(expr.position, {
      message: `The type name "${expr.target.name}" after "is" is not a number type or Bool.`,
      context: `the "is" at position ${expr.position}`,
      why: "The validator checks the type name of every type test before evaluation, so this name should have been accepted.",
      fix: "Write a number type or Bool after is.",
    });
  }
  if (target === "Bool") return { ok: true, value: typeof operand.value === "boolean" };
  if (!isNum(operand.value)) return { ok: true, value: false };
  return { ok: true, value: fits(target, operand.value.value) };
}
