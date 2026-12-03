import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { NameExpr, Operand } from "../ast/ast.ts";
import { isNum } from "../ast/atoms.ts";
import { structAsScalar } from "./collection/aggregate";
import { arrayAsScalar } from "./collection/array";
import { isArray, isReference, isScalarValue, lookup, type Env, type Value } from "./runtime/env";
import { convertTo } from "./runtime/operators";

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
 * Evaluates a name read as a value. A name that holds an array or a struct, or a reference, is not a single value.
 * @param expr The name read.
 * @param env The blocks being evaluated.
 * @returns Ok with the scalar, or Err describing the failure.
 */
export function nameValue(expr: NameExpr, env: Env): Result<Operand, TuffError> {
  const binding = lookup(env, expr.name);
  if (binding === undefined) return missingName(expr.position, expr.name);

  if (isReference(binding.value)) {
    return internalError(expr.position, {
      message: `Name "${expr.name}" holds a reference, and a reference cannot be used as a value.`,
      context: `the name "${expr.name}" at position ${expr.position}`,
      why: "A reference is an alias, not a value, so it cannot be combined with other values.",
      fix: `Read the value it points to with *${expr.name}.`,
    });
  }

  if (isArray(binding.value)) return arrayAsScalar(expr.position, `Name "${expr.name}"`);
  if (!isScalarValue(binding.value)) return structAsScalar(expr.position, `Name "${expr.name}"`);
  return { ok: true, value: binding.value };
}

/**
 * Evaluates a dereference `*name`: the scalar that the reference held by the name points at.
 * @param name The name holding the reference.
 * @param position Zero-based source index of the name.
 * @param env The blocks being evaluated.
 * @returns Ok with the referenced scalar, or Err if the name does not hold a reference to a scalar.
 */
export function dereferenceValue(name: string, position: number, env: Env): Result<Operand, TuffError> {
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
  if (!isScalarValue(target)) return structAsScalar(position, `The reference "${name}" points at a struct`);
  return { ok: true, value: target };
}

/**
 * Converts a value to the type of the binding it is stored in, so a variable keeps the type of its declaration.
 * @param current What the binding holds now.
 * @param value The value being stored.
 * @param position Zero-based source index of the assignment.
 * @returns Ok with the value to store, or Err if it is outside the binding's range.
 */
export function conformed(current: Value, value: Operand, position: number): Result<Operand, TuffError> {
  if (!isScalarValue(current) || !isNum(current) || !isNum(value)) return { ok: true, value };
  return convertTo(value, current.type, position);
}

