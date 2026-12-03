import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import { declaredOf } from "../ast/annotation.ts";
import type { IsExpr, Operand } from "../ast/ast.ts";
import { isNum, RECORD_NAME } from "../ast/atoms.ts";
import { fits } from "../ast/numeric.ts";
import { type RunState } from "./budget.ts";
import { storedValue, type Evaluators } from "./function.ts";
import { matchesShape } from "./record-shape.ts";
import { isDefinition, isFunction, isScalarValue, isStruct, lookup, type Env, type StructValue } from "./runtime/env.ts";

/**
 * Evaluates a type test. A number is true when it lies within the range of the number type named, and a boolean is true when
 * the name is Bool. A record is true when it came from a call to the function named, or when its fields match the struct named.
 * Any other pairing is false.
 * @param expr The type test.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop and call budget shared by the run.
 * @param evaluators Evaluates the operand.
 * @returns Ok with the boolean, or Err describing the failure.
 */
export function isValue(expr: IsExpr, env: Env, run: RunState, evaluators: Evaluators): Result<Operand, TuffError> {
  const operand = storedValue(expr.operand, undefined, expr.position, env, run, evaluators);
  if (!operand.ok) return operand;

  if (isStruct(operand.value)) return recordIs(expr, operand.value, env);

  if (!isScalarValue(operand.value)) {
    return internalError(expr.position, {
      message: `The operand of "is" at position ${expr.position} is neither a number, a boolean nor a record.`,
      context: `the "is" at position ${expr.position}`,
      why: "The validator accepts only numbers, booleans and records as the operand of a type test, so this value should have been rejected.",
      fix: "Test a number, a boolean or a record with is.",
    });
  }

  const target = declaredOf(expr.target.name);
  if (target === undefined) return { ok: true, value: false };
  if (target === "Bool") return { ok: true, value: typeof operand.value === "boolean" };
  if (!isNum(operand.value)) return { ok: true, value: false };
  return { ok: true, value: fits(target, operand.value.value) };
}

/**
 * Evaluates a type test whose operand is a record: it is true for a function name when the function returned the record, and for
 * a struct name when the record's fields match the struct's.
 * @param expr The type test.
 * @param record The record the operand evaluated to.
 * @param env The blocks being evaluated, outermost first.
 * @returns Ok with the boolean, or Err if the name after is is not in scope.
 */
function recordIs(expr: IsExpr, record: StructValue, env: Env): Result<Operand, TuffError> {
  if (declaredOf(expr.target.name) !== undefined) return { ok: true, value: false };

  if (record.name !== RECORD_NAME) {
    return internalError(expr.position, {
      message: `The operand of "is" at position ${expr.position} is a declared struct, which a type test does not accept.`,
      context: `the "is" at position ${expr.position}`,
      why: "The validator accepts only numbers, booleans and bare-this records as the operand of a type test.",
      fix: "Test a record from this, or a number or boolean, with is.",
    });
  }

  const binding = lookup(env, expr.target.name);

  if (binding === undefined) {
    return internalError(expr.position, {
      message: `The name "${expr.target.name}" after "is" is not bound when the type test is evaluated.`,
      context: `the "is" at position ${expr.position}`,
      why: "The validator checks the name after is against the blocks in scope before evaluation, so this name should have been found.",
      fix: "Declare the function or struct before the type test.",
    });
  }
  if (isFunction(binding.value)) return { ok: true, value: record.origin === binding.value.declaration };
  if (isDefinition(binding.value)) return { ok: true, value: matchesShape(record, binding.value.fields) };
  return { ok: true, value: false };
}
