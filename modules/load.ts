import { type Result } from "../core/result.ts";
import { fail, type TuffError } from "../core/tuff-error.ts";
import type { Operand } from "../evaluator/ast/ast.ts";
import { evaluateModule, type ModuleRun } from "../evaluator/eval/module.ts";
import { type Scope } from "../evaluator/eval/runtime/env.ts";
import { resolveAliases } from "../evaluator/alias/resolve.ts";
import { parseModule } from "../evaluator/parse/program.ts";
import { type StaticScope } from "../evaluator/validate/base/scope.ts";
import { type ValueType } from "../evaluator/validate/types/type-model";
import { validateModule } from "../evaluator/validate/program.ts";
import { tokenize } from "../lexer/tokenize.ts";
import { moduleReads } from "./reads.ts";

/** A module after it has run: its export types for the modules that read it, and the values of its exports. */
export interface LoadedModule {
  /** The types of the exports, which the modules that read this one are checked against. */
  types: Map<string, ValueType>;
  /** The values of the exports, which the modules that read this one evaluate with. */
  values: Map<string, Operand>;
  /** The module's final value. */
  result: Operand;
}

/**
 * Reports modules that read one another in a cycle, which leaves no order in which to run them.
 * @param cycle The modules in the cycle, the first and last being the same module.
 * @returns A failed Result describing the cycle.
 */
function cycleError(cycle: string[]): Result<never, TuffError> {
  const path = cycle.join(" -> ");
  return fail({
    kind: "module",
    message: "The modules read one another in a cycle.",
    context: `the reads ${path}`,
    why: "A module's exports are computed before the modules that read them, so a cycle has no order in which to run its modules.",
    fix: "Remove one of the reads that close the cycle.",
  });
}

/** A failed result, as the parser, validator and evaluator return it, holding the error. */
interface Failed {
  /** The error that the failed step reported. */
  error: TuffError;
}

/**
 * Names the module that an error came from, by adding it to the error's context.
 * @param name The module's key.
 * @param failed The failed result of the module's own parse, check or run.
 * @returns A failed Result whose context names the module.
 */
function inModule<T>(name: string, failed: Failed): Result<T, TuffError> {
  return fail({ ...failed.error, context: `${failed.error.context}, in the module "${name}"` });
}

/**
 * Checks and runs one module after the modules it reads. Each module runs once, and its result is kept for the modules that read it.
 * @param name The module's key.
 * @param modules The sources of all modules, by key.
 * @param path The modules being loaded that lead to this one, outermost first.
 * @param loaded The modules already run, by key.
 * @returns Ok with the loaded module, or Err describing the first failure.
 */
export function loadModule(name: string, modules: Record<string, string>, path: string[], loaded: Map<string, LoadedModule>): Result<LoadedModule, TuffError> {
  const done = loaded.get(name);
  if (done !== undefined) return { ok: true, value: done };

  const source = modules[name] ?? "";
  const tokens = tokenize(source);
  if (!tokens.ok) return inModule(name, tokens);
  const body = parseModule(tokens.value, source.length);
  if (!body.ok) return inModule(name, body);
  const resolved = resolveAliases(body.value);
  if (!resolved.ok) return inModule(name, resolved);

  const chain = [...path, name];
  const imports: StaticScope = new Map();
  const values: Scope = new Map();

  for (const imported of moduleReads(body.value, modules)) {
    if (chain.includes(imported)) return cycleError([...chain, imported]);
    const dependency = loadModule(imported, modules, chain, loaded);
    if (!dependency.ok) return dependency;
    imports.set(imported, { kind: "module", exports: dependency.value.types });
    values.set(imported, { value: { kind: "module", exports: dependency.value.values } });
  }
  const checked = validateModule(body.value, imports);
  if (!checked.ok) return inModule(name, checked);
  const ran: Result<ModuleRun, TuffError> = evaluateModule(body.value, values);
  if (!ran.ok) return inModule(name, ran);

  const loadedModule: LoadedModule = { types: checked.value, values: ran.value.exports, result: ran.value.result };
  loaded.set(name, loadedModule);
  return { ok: true, value: loadedModule };
}
