import { resolveAliases } from "./evaluator/alias/resolve.ts";
import { exitCodeOf } from "./evaluator/eval/enum.ts";
import { evaluateProgram } from "./evaluator/eval/evaluate.ts";
import { parseProgram } from "./evaluator/parse/program.ts";
import { validateProgram } from "./evaluator/validate/program.ts";
import { loadModule } from "./modules/load.ts";
import type { Result } from "./core/result.ts";
import { fail, type TuffError } from "./core/tuff-error.ts";
import { tokenize } from "./lexer/tokenize.ts";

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
  const resolved = resolveAliases(program.value);
  if (!resolved.ok) return resolved;
  const valid = validateProgram(program.value);
  if (!valid.ok) return valid;
  return evaluateProgram(program.value);
}

/**
 * Interprets the entry module of a set of named Tuff modules. The entry is a path of names, as a list: a single name is a top-level
 * module, and each further name is a module nested in the one before it. The path is joined with "/" to find the module's source in
 * the map, and that source is run as a module. A module reads an export of another module by naming it, so lib.x reads the export x of
 * the module lib. Only the modules that a source reads are run, each once.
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
