import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { Body, Operand } from "../ast/ast.ts";
import { type RunState } from "./budget.ts";
import { evaluateExpr, execute } from "./evaluate.ts";
import { type Env, isScalarValue, type Scope } from "./runtime/env.ts";

/** The outcome of running a module: its final value, and the values of the declarations it marks out. */
export interface ModuleRun {
  /** The module's final value. */
  result: Operand;
  /** The values of the module's exports, by name. */
  exports: Map<string, Operand>;
}

/**
 * Evaluates a module: its statements, then its final expression, in a block that shares the module's imports. Then reads the
 * values of its exports from that block.
 * @param body The parsed module.
 * @param imports The block holding the modules the module reads, each with its exports.
 * @returns Ok with the module's final value and exports, or Err describing the failure.
 */
export function evaluateModule(body: Body, imports: Scope): Result<ModuleRun, TuffError> {
  const env: Env = [imports];
  const scope: Scope = new Map();
  env.push(scope);
  const run: RunState = { iterations: 0, depth: 0 };

  for (const statement of body.statements) {
    const done = execute(statement, env, scope, run);
    if (!done.ok) return done;
  }
  const result = evaluateExpr(body.result, env, run);
  if (!result.ok) return result;
  const exports = new Map<string, Operand>();

  for (const statement of body.statements) {
    if (statement.kind !== "let" || !statement.exported) continue;
    const binding = scope.get(statement.name);

    if (binding === undefined || !isScalarValue(binding.value)) {
      return internalError(statement.namePosition, {
        message: `The export "${statement.name}" does not hold a single value.`,
        context: `the declaration "out let ${statement.name}" at position ${statement.namePosition}`,
        why: "The validator accepts only exports that hold a number, a boolean or an enum value, so this export should hold one.",
        fix: `Declare "${statement.name}" with a single value, or remove the out.`,
      });
    }
    exports.set(statement.name, binding.value);
  }
  return { ok: true, value: { result: result.value, exports } };
}
