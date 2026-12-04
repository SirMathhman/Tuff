import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import { annotationMismatch } from "../base/errors";
import { referenceSignature } from "../function/value-errors";
import { lookupFunction, lookupStatic, type Scopes, type StaticBinding } from "../base/scope";
import { type FunctionBinding } from "../types/type-model";
import { isFunctionType, isStructType, sameType, type FunctionType, type Type } from "../types/type-model";
import { fitInteger } from "../types/resolve";
import type { Expr } from "../../ast/ast";
import { thisScopes } from "../base/this-scope";
import type { CallExpr } from "../../ast/ast";

/**
 * Checks the found type of a value against a function type it is declared with: the function types must be the same.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The function type given.
 * @param found The value's type, or the failure of checking the value.
 * @param literal The integer that a named function returns, if its result is inferred as a plain integer literal.
 * @returns Ok with the annotated type, or Err if the value does not have that function type.
 */
export function fittedFunction(name: string, position: number, annotated: FunctionType, found: Result<Type, TuffError>, literal: number | undefined): Result<Type, TuffError> {
  if (!found.ok) return found;
  if (sameType(annotated, found.value)) return { ok: true, value: annotated };

  if (literal !== undefined && isFunctionType(found.value) && typeof annotated.result === "string" && annotated.result !== "boolean" && sameType(annotated, { ...found.value, result: annotated.result })) {
    const range = fitInteger(annotated.result, literal, position);
    if (!range.ok) return range;
    return { ok: true, value: annotated };
  }
  return annotationMismatch(name, annotated, found.value, position);
}

/**
 * Gives the literal that a named function returns, when its result is an inferred plain integer, so that the literal can be fitted.
 * @param value The value being declared or passed.
 * @param scopes The enclosing blocks.
 * @returns The integer, or undefined if the value is not a name of such a function.
 */
export function namedLiteralOf(value: Expr, scopes: Scopes): number | undefined {
  if (value.kind !== "name") return undefined;
  return lookupFunction(thisScopes(scopes, value.scope), value.name)?.literal;
}

/**
 * Gives the function type of a function declared with fn, which a name for it holds as a value.
 * @param name The function's name, for the message.
 * @param binding The function's signature.
 * @param position Zero-based source index of the name.
 * @returns Ok with the function type, or Err if a parameter or the result is a reference, which a function type cannot hold.
 */
export function functionValueType(name: string, binding: FunctionBinding, position: number): Result<FunctionType, TuffError> {
  const hasReference = binding.result.reference !== undefined || binding.params.some((param) => param.reference !== undefined);
  if (hasReference) return referenceSignature(name, position);
  return { ok: true, value: { kind: "function-type", params: binding.params.map((param) => param.type), result: binding.result.type } };
}

/**
 * Gives the signature of a function type, as a binding a call checks its arguments against.
 * @param type The function type.
 * @returns The function's signature.
 */
export function functionBinding(type: FunctionType): FunctionBinding {
  return {
    kind: "function",
    params: type.params.map((param) => ({ name: "", type: param })),
    result: { name: "", type: type.result },
    resultParam: undefined,
  };
}

/**
 * Gives the signature that a call of a name holding a function value checks its arguments against.
 * @param binding The binding the name holds, if it is found.
 * @returns The signature as a function binding, or undefined if the name does not hold a function value.
 */
export function heldCallee(binding: StaticBinding | undefined): FunctionBinding | undefined {
  if (binding?.kind !== "scalar" || !isFunctionType(binding.type)) return undefined;
  return functionBinding(binding.type);
}

/**
 * Finds the function that a named call names: a function in scope for a plain call, or a function of the record for a method call.
 * @param expr The call.
 * @param scopes The enclosing blocks.
 * @returns The function, or undefined if the call names no function.
 */
export function namedCalleeOf(expr: CallExpr, scopes: Scopes): FunctionBinding | undefined {
  if (expr.receiver === undefined) return lookupFunction(thisScopes(scopes, expr.scope), expr.name) ?? heldCallee(lookupStatic(thisScopes(scopes, expr.scope), expr.name));
  const record = lookupStatic(thisScopes(scopes, expr.receiver.scope), expr.receiver.name);
  if (record?.kind !== "scalar" || !isStructType(record.type)) return undefined;
  return record.type.functions?.get(expr.name);
}
