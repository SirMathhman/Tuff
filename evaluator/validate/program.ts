import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { Body } from "../ast/ast.ts";
import { enumResult } from "./base/enum-errors.ts";
import { notExportable } from "./base/module-errors.ts";
import { type StaticScope } from "./base/scope.ts";
import { isEnumType, isArrayType, isFunctionType, isStructType, type ValueType } from "./types/type-model";
import { validateDivisors } from "./divisor.ts";
import { checkExpr } from "./expression.ts";
import { checkBody, checkModuleBody } from "./statement.ts";

/**
 * Validates a parsed program before it runs: names, mutability, references and types are checked first, in source order,
 * then the program's final value must be a number or a boolean, and last each literal division by zero is rejected.
 * @param body The parsed program.
 * @returns Ok if the program is valid, or Err describing the first failure.
 */
export function validateProgram(body: Body): Result<null, TuffError> {
  const semantic = checkBody(body, [], checkExpr);
  if (!semantic.ok) return semantic;
  if (isEnumType(semantic.value)) return enumResult(0);
  return validateDivisors(body);
}

/**
 * Finds the types of a module's exports: each top-level declaration marked out, which must hold a single value.
 * @param body The module's body.
 * @param scope The module's block, after its statements are checked.
 * @returns Ok with each export's type by name, or Err if an export is an array, a struct or a reference.
 */
function exportTypes(body: Body, scope: StaticScope): Result<Map<string, ValueType>, TuffError> {
  const exports = new Map<string, ValueType>();

  for (const statement of body.statements) {
    if (statement.kind !== "let" || !statement.exported) continue;
    const binding = scope.get(statement.name);
    const type = binding?.kind === "scalar" ? binding.type : undefined;
    if (type === undefined || isArrayType(type) || isStructType(type) || isFunctionType(type)) return notExportable(statement.name, statement.namePosition);
    exports.set(statement.name, type);
  }
  return { ok: true, value: exports };
}

/**
 * Validates a module before it runs, like validateProgram, and finds its exports. The module's imports are the names of the
 * modules it reads, each with that module's exports.
 * @param body The parsed module.
 * @param imports The block holding the modules the module reads.
 * @returns Ok with the module's exports by name, or Err describing the first failure.
 */
export function validateModule(body: Body, imports: StaticScope): Result<Map<string, ValueType>, TuffError> {
  const checked = checkModuleBody(body, imports, checkExpr);
  if (!checked.ok) return checked;
  if (isEnumType(checked.value.type)) return enumResult(0);
  const exports = exportTypes(body, checked.value.scope);
  if (!exports.ok) return exports;
  const divisors = validateDivisors(body);
  if (!divisors.ok) return divisors;
  return exports;
}
