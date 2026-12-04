import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import { annotationMismatch } from "../base/errors";
import { referenceSignature } from "../function/value-errors";
import { isFunctionType, sameType, type FunctionBinding, type FunctionType, type StaticBinding, type Type } from "../base/scope";

/**
 * Checks the found type of a value against a function type it is declared with: the function types must be the same.
 * @param name The name being declared, for the message.
 * @param position Zero-based source index of the declaration.
 * @param annotated The function type given.
 * @param found The value's type, or the failure of checking the value.
 * @returns Ok with the annotated type, or Err if the value does not have that function type.
 */
export function fittedFunction(name: string, position: number, annotated: FunctionType, found: Result<Type, TuffError>): Result<Type, TuffError> {
  if (!found.ok) return found;
  if (sameType(annotated, found.value)) return { ok: true, value: annotated };
  return annotationMismatch(name, annotated, found.value, position);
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
 * Gives the signature that a call of a name holding a function value checks its arguments against.
 * @param binding The binding the name holds, if it is found.
 * @returns The signature as a function binding, or undefined if the name does not hold a function value.
 */
export function heldCallee(binding: StaticBinding | undefined): FunctionBinding | undefined {
  if (binding?.kind !== "scalar" || !isFunctionType(binding.type)) return undefined;
  const { params, result } = binding.type;
  return {
    kind: "function",
    params: params.map((type) => ({ name: "", type })),
    result: { name: "", type: result },
    resultParam: undefined,
  };
}
