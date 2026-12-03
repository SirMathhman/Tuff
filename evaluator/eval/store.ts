import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { Scalar } from "../ast/ast.ts";
import { isArray, isReference, type Env, lookup, type Value } from "./env.ts";
import { arrayAsScalar } from "./array.ts";
import { convertTo } from "./operators.ts";

/**
 * Reports a name with no binding at evaluation time. The validator checks every name, so this means the AST is inconsistent.
 * @param position Zero-based source index of the name.
 * @param name The name that could not be found.
 * @returns A failed Result describing the missing name.
 */
export function missingName(position: number, name: string): Result<never, TuffError> {
  return internalError(position, {
    message: `Name "${name}" has no binding when the expression is evaluated.`,
    context: `the name "${name}" at position ${position}`,
    why: "The validator checks that every name is declared before it is used, so the binding should exist here.",
    fix: `Declare "${name}" with let in this block or an enclosing one before using it.`,
  });
}

/**
 * Evaluates a dereference `*name`: the scalar that the reference held by the name points at.
 * @param name The name holding the reference.
 * @param position Zero-based source index of the name.
 * @param env The blocks being evaluated.
 * @returns Ok with the referenced scalar, or Err if the name does not hold a reference to a scalar.
 */
export function dereferenceValue(name: string, position: number, env: Env): Result<Scalar, TuffError> {
  const binding = lookup(env, name);
  if (binding === undefined) return missingName(position, name);

  if (!isReference(binding.value)) {
    return internalError(position, {
      message: `Name "${name}" does not hold a reference, so "*" has nothing to read.`,
      context: `the "*" applied to "${name}" at position ${position}`,
      why: "Only a name bound to a reference can be dereferenced.",
      fix: `Remove the "*", or bind a reference to it with let r = &${name};.`,
    });
  }
  const target = binding.value.target.value;

  if (isArray(target)) return arrayAsScalar(position, `The reference "${name}" points at an array`);

  if (isReference(target)) {
    return internalError(position, {
      message: `Name "${name}" refers to a reference, and only a value can be read here.`,
      context: `the "*" applied to "${name}" at position ${position}`,
      why: "A reference points at a value, and a reference to a reference cannot be read as a value.",
      fix: "Point the reference at a binding that holds a value.",
    });
  }
  return { ok: true, value: target };
}

/**
 * Converts a value to the type of the binding it is stored in, so a variable keeps the type of its declaration.
 * @param current What the binding holds now.
 * @param value The value being stored.
 * @param position Zero-based source index of the assignment.
 * @returns Ok with the value to store, or Err if it is outside the binding's range.
 */
export function conformed(current: Value, value: Scalar, position: number): Result<Scalar, TuffError> {
  if (isReference(current) || isArray(current) || typeof current === "boolean" || typeof value === "boolean") return { ok: true, value };
  return convertTo(value, current.type, position);
}

