import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import { declaredOf } from "../../ast/annotation";
import type { IsExpr } from "../../ast/ast";
import { RECORD_NAME } from "../../ast/atoms";
import { checkValue } from "../collection/value";
import { type CheckExpr, type StaticEntry, type Scopes } from "../base/scope";
import { isArrayType, isEnumType, isStructType, type ValueType } from "./type-model";

/**
 * Checks a type test, `operand is Name`. The operand must be a number, a boolean or a record from this, and the name must be a number
 * type, Bool, a function or a struct. The test itself is a boolean, so it can be used wherever a boolean can.
 * @param expr The type test.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the operand.
 * @returns Ok with boolean, or Err describing the first failure.
 */
export function isType(expr: IsExpr, scopes: Scopes, check: CheckExpr): Result<ValueType, TuffError> {
  const operand = checkValue(expr.operand, scopes, check);
  if (!operand.ok) return operand;

  if (isEnumType(operand.value)) {
    return invalidSource(expr.position, {
      message: '"is" tests a number or a boolean, but its operand is an enum value.',
      context: `the "is" at position ${expr.position}`,
      why: "A type test checks whether a value fits a number type, or is a Bool, and an enum value has no number or boolean form.",
      fix: "Test a number or a boolean with is, or compare enum values with == and !=.",
    });
  }

  if (isArrayType(operand.value) || (isStructType(operand.value) && operand.value.name !== RECORD_NAME)) {
    return invalidSource(expr.position, {
      message: '"is" tests a number, a boolean or a record, but its operand is an array or a declared struct.',
      context: `the "is" at position ${expr.position}`,
      why: "A type test checks a single value against a number type or Bool, or a record against a function or struct, and an array or declared struct is neither.",
      fix: "Test a number, a boolean, or a record from this with is.",
    });
  }

  if (declaredOf(expr.target.name) !== undefined) return { ok: true, value: "boolean" };

  const entry = entryOf(scopes, expr.target.name);
  if (entry?.kind === "function" || entry?.kind === "definition") return { ok: true, value: "boolean" };

  return invalidSource(expr.target.position, {
    message: `"${expr.target.name}" after "is" is not a number type, Bool, a function or a struct.`,
    context: `the name "${expr.target.name}" at position ${expr.target.position}`,
    why: "A type test checks a value against a number type, such as I32, against Bool, or a record against a function or struct, and no other name.",
    fix: "Write a number type, Bool, a declared function or a declared struct after is.",
  });
}

/**
 * Finds the innermost entry for a name, whatever kind of declaration it is.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to find.
 * @returns The entry, or undefined if no enclosing block declares the name.
 */
function entryOf(scopes: Scopes, name: string): StaticEntry | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry;
  }
  return undefined;
}
