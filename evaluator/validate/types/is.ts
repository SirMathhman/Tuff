import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import { declaredOf } from "../../ast/annotation";
import type { IsExpr } from "../../ast/ast";
import { type CheckExpr, type Scopes, type ValueType } from "../base/scope";

/**
 * Checks a type test, `operand is Name`. The operand must be a number or a boolean, and the name must be a number type or Bool.
 * The test itself is a boolean, so it can be used wherever a boolean can.
 * @param expr The type test.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the operand.
 * @returns Ok with boolean, or Err describing the first failure.
 */
export function isType(expr: IsExpr, scopes: Scopes, check: CheckExpr): Result<ValueType, TuffError> {
  const operand = check(expr.operand, scopes);
  if (!operand.ok) return operand;

  if (typeof operand.value !== "string") {
    return invalidSource(expr.position, {
      message: '"is" tests a number or a boolean, but its operand is an enum value.',
      context: `the "is" at position ${expr.position}`,
      why: "A type test checks whether a value fits a number type, or is a Bool, and an enum value has no number or boolean form.",
      fix: "Test a number or a boolean with is, or compare enum values with == and !=.",
    });
  }

  if (declaredOf(expr.target.name) === undefined) {
    return invalidSource(expr.target.position, {
      message: `"${expr.target.name}" after "is" is not a number type or Bool.`,
      context: `the type name "${expr.target.name}" at position ${expr.target.position}`,
      why: "A type test checks a value against a number type, such as I32, or against Bool, and no other type.",
      fix: "Write a number type or Bool after is, such as x is I32 or x is Bool.",
    });
  }
  return { ok: true, value: "boolean" };
}
