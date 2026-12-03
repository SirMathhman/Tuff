import { evaluateProgram } from "./evaluator/eval/evaluate.ts";
import { evaluateModule, type ModuleRun } from "./evaluator/eval/module.ts";
import { exitCodeOf } from "./evaluator/eval/enum.ts";
import { type Scope } from "./evaluator/eval/runtime/env.ts";
import { parseModule, parseProgram } from "./evaluator/parse/program.ts";
import { validateModule, validateProgram } from "./evaluator/validate/program.ts";
import { type StaticScope, type ValueType } from "./evaluator/validate/base/scope.ts";
import type { Operand } from "./evaluator/ast/ast.ts";
import type { Token } from "./lexer/tokens.ts";
import { tokenize } from "./lexer/tokenize.ts";
import type { Result } from "./core/result.ts";
import { fail, type TuffError } from "./core/tuff-error.ts";

/**
 * Interprets Tuff source code: integer arithmetic, booleans, let declarations, blocks, conditionals, loops and matches.
 * The source is parsed into an AST, then validated for names, types and literal division by zero, before any part of it is evaluated.
 * @param tuffSource The Tuff source code.
 * @returns Ok with the resulting exit code, or Err describing the failure.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  const program = parseProgram(tokens.value, tuffSource.length);
  if (!program.ok) return program;
  const valid = validateProgram(program.value);
  if (!valid.ok) return valid;
  return evaluateProgram(program.value);
}

/**
 * Interprets the entry module of a set of named Tuff modules. The entry is a path of names, as a list: a single name is a top-level
 * module, and each further name is a module nested in the one before it. The path is joined with "/" to find the module's source in
 * the map, and that source is run as a module. A module reads an export of another module by naming it, so lib.x reads the export x of the
 * module lib. Only the modules that a source names are run, each once.
 * @param entry The entry path, as a list of at least one name.
 * @param modules Each module's path, joined with "/", mapped to its Tuff source.
 * @returns Ok with the exit code, or Err if the entry is empty, or names no module in the map.
 */
export function interpretTuffModules(entry: string[], modules: Record<string, string>): Result<number, TuffError> {
  const key = entry.join("/");

  if (entry.length === 0) {
    return fail({
      kind: "module",
      message: "The entry must name at least one module.",
      context: "the entry list []",
      why: "Interpretation starts from an entry module, so an empty list does not say where to start.",
      fix: "Pass a list holding the entry module name, such as [\"main\"].",
    });
  }

  if (entry.some((name) => name.includes("/"))) {
    return fail({
      kind: "module",
      message: "A module name contains \"/\", which joins the names of an entry path.",
      context: `the entry path ${JSON.stringify(entry)}`,
      why: "A path is found by joining its names with \"/\", so a name holding \"/\" could match a different path.",
      fix: "Rename the module so its name has no \"/\".",
    });
  }

  if (!Object.hasOwn(modules, key)) {
    return fail({
      kind: "module",
      message: `No module at "${key}" was given.`,
      context: `the entry path ${JSON.stringify(entry)}`,
      why: "The entry module's source is read from the map of modules, so the map must hold an entry for its path.",
      fix: `Add "${key}" to the map of modules with its Tuff source as the value.`,
    });
  }
  const loaded = loadModule(key, modules, [], new Map());
  if (!loaded.ok) return loaded;
  return exitCodeOf(loaded.value.result);
}

/** A module after it has run: its export types for the modules that read it, and the values of its exports. */
interface LoadedModule {
  /** The types of the exports, which the modules that read this one are checked against. */
  types: Map<string, ValueType>;
  /** The values of the exports, which the modules that read this one evaluate with. */
  values: Map<string, Operand>;
  /** The module's final value. */
  result: Operand;
}

/**
 * Finds the modules that a source reads: each name followed by a dot and a field, where the name is the key of a module given.
 * @param tokens The source's tokens.
 * @param modules The sources of all modules, by key.
 * @returns The distinct names of the modules read, in source order.
 */
function importedNames(tokens: Token[], modules: Record<string, string>): string[] {
  const names = new Set<string>();

  tokens.forEach((token, index) => {
    const dot = tokens[index + 1];
    const field = tokens[index + 2];

    if (token.kind === "identifier" && dot?.kind === "dot" && field?.kind === "identifier" && Object.hasOwn(modules, token.name)) {
      names.add(token.name);
    }
  });
  return [...names];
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

/**
 * Checks and runs one module after the modules it reads. Each module runs once, and its result is kept for the modules that read it.
 * @param name The module's key.
 * @param modules The sources of all modules, by key.
 * @param path The modules being loaded that lead to this one, outermost first.
 * @param loaded The modules already run, by key.
 * @returns Ok with the loaded module, or Err describing the first failure.
 */
function loadModule(name: string, modules: Record<string, string>, path: string[], loaded: Map<string, LoadedModule>): Result<LoadedModule, TuffError> {
  const done = loaded.get(name);
  if (done !== undefined) return { ok: true, value: done };

  const source = modules[name] ?? "";
  const tokens = tokenize(source);
  if (!tokens.ok) return tokens;
  const body = parseModule(tokens.value, source.length);
  if (!body.ok) return body;

  const chain = [...path, name];
  const imports: StaticScope = new Map();
  const values: Scope = new Map();

  for (const imported of importedNames(tokens.value, modules)) {
    if (chain.includes(imported)) return cycleError([...chain, imported]);
    const dependency = loadModule(imported, modules, chain, loaded);
    if (!dependency.ok) return dependency;
    imports.set(imported, { kind: "module", exports: dependency.value.types });
    values.set(imported, { value: { kind: "module", exports: dependency.value.values } });
  }
  const checked = validateModule(body.value, imports);
  if (!checked.ok) return checked;
  const ran: Result<ModuleRun, TuffError> = evaluateModule(body.value, values);
  if (!ran.ok) return ran;

  const loadedModule: LoadedModule = { types: checked.value, values: ran.value.exports, result: ran.value.result };
  loaded.set(name, loadedModule);
  return { ok: true, value: loadedModule };
}
