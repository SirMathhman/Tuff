import { type Result } from "../../../core/result";
import { internalError, type TuffError } from "../../../core/tuff-error";
import { RECORD_NAME } from "../../ast/atoms";
import type { Expr, FieldExpr, Operand } from "../../ast/ast";
import { isArray, isFunction, isModule, isScalarValue, isStruct, lookup, type Env, type FunctionValue, type ModuleValue, type Scope, type StructValue, type Value } from "../runtime/env";

/**
 * Reports a state that the validator should have ruled out, so the interpreter itself is wrong.
 * @param position Zero-based source index of the node that reached the state.
 * @param message What went wrong.
 * @param fix How the AST would be consistent.
 * @returns A failed Result describing the interpreter defect.
 */
export function defect(position: number, message: string, fix: string): Result<never, TuffError> {
  return internalError(position, {
    message,
    context: `the node at position ${position}`,
    why: "The validator checks arrays and structs before evaluation, so this state should not be reachable; this means the AST is inconsistent.",
    fix,
  });
}

/**
 * Reports a struct read where a single value is needed. The validator keeps structs out of scalar expressions, so reaching this
 * means the AST is inconsistent.
 * @param position Zero-based source index of the struct or name.
 * @param subject The struct as written, such as Name "pt".
 * @returns A failed Result describing the interpreter defect.
 */
export function structAsScalar(position: number, subject: string): Result<never, TuffError> {
  return defect(position, `${subject} cannot be used as a single value, because it is a struct.`, "Read one field with name.field.");
}

/**
 * Finds the value a name or a field chain holds: a name's binding, or the field of a struct that another such chain holds.
 * @param expr The name or field read.
 * @param position Zero-based source index of the read.
 * @param env The blocks being evaluated.
 * @returns Ok with the held value, which may be a scalar, an array or a struct, or Err if the read names nothing.
 */
export function heldValue(expr: Expr, position: number, env: Env): Result<Value, TuffError> {
  if (expr.kind === "name") {
    const binding = lookup(env, expr.name);
    if (binding === undefined) return defect(position, `Name "${expr.name}" is not bound when it is read.`, `Declare "${expr.name}" with let first.`);
    return { ok: true, value: binding.value };
  }
  if (expr.kind !== "field") return defect(position, "The expression does not name a stored value.", "Read the value through a name or a field.");
  const module = moduleOfRead(expr, env);
  if (module !== undefined) return exportRead(expr, module);

  const holder = structOf(expr.base, position, env);
  if (!holder.ok) return holder;
  const field = holder.value.fields.get(expr.name);
  if (field === undefined) return defect(position, `The struct ${holder.value.name} has no field "${expr.name}".`, "Declare the field in the struct.");
  return { ok: true, value: field };
}

/**
 * Finds the struct that a name or field chain holds.
 * @param expr The expression that should hold a struct.
 * @param position Zero-based source index of the read that needs the struct.
 * @param env The blocks being evaluated.
 * @returns Ok with the struct, or Err if the expression holds something else.
 */
export function structOf(expr: Expr, position: number, env: Env): Result<StructValue, TuffError> {
  const held = heldValue(expr, position, env);
  if (!held.ok) return held;
  if (!isStruct(held.value)) return defect(position, "A field is read from a value that is not a struct.", "Check the declaration of the value.");
  return { ok: true, value: held.value };
}

/**
 * Gives the record that a bare this evaluates to: a struct whose fields are copies of the values the innermost block declares.
 * @param env The blocks being evaluated, outermost first.
 * @returns The record.
 */
export function recordValue(env: Env): StructValue {
  const innermost: Scope = env[env.length - 1] ?? new Map();
  const fields = new Map<string, Value>();

  const functions = new Map<string, FunctionValue>();

  for (const [name, binding] of innermost) {
    if (isScalarValue(binding.value) || isArray(binding.value) || isStruct(binding.value)) fields.set(name, copyOf(binding.value));
    if (isFunction(binding.value)) functions.set(name, binding.value);
  }
  return { kind: "struct", name: RECORD_NAME, fields, functions };
}

/**
 * Finds the module that a field read names, as in lib.x where lib is a module.
 * @param expr The field read.
 * @param env The blocks being evaluated.
 * @returns The module, or undefined if the base is not a name bound to a module.
 */
export function moduleOfRead(expr: FieldExpr, env: Env): ModuleValue | undefined {
  if (expr.base.kind !== "name") return undefined;
  const binding = lookup(env, expr.base.name);
  return binding !== undefined && isModule(binding.value) ? binding.value : undefined;
}

/**
 * Reads an export of a module, `module.name`. The validator has checked that the module exports the name.
 * @param expr The field read.
 * @param module The module read.
 * @returns Ok with the exported value, or Err if the module has no such export.
 */
export function exportRead(expr: FieldExpr, module: ModuleValue): Result<Operand, TuffError> {
  const value = module.exports.get(expr.name);
  if (value === undefined) return defect(expr.position, `The module does not export "${expr.name}".`, "Check the name of the export.");
  return { ok: true, value };
}

/**
 * Copies a value so that the copy can change without changing the original: arrays and structs are copied, and their parts too.
 * @param value The value to copy.
 * @returns The copy.
 */
export function copyOf(value: Value): Value {
  if (isStruct(value)) {
    const fields = new Map<string, Value>([...value.fields].map(([name, field]): [string, Value] => [name, copyOf(field)]));
    return { kind: "struct", name: value.name, fields, functions: value.functions, origin: value.origin, declaration: value.declaration };
  }
  if (isArray(value)) return { kind: "array", elements: [...value.elements] };
  return value;
}
