import { checkProgram } from "./compiler/check/checker.ts";
import { emitProgram } from "./compiler/emitter.ts";
import { parseTuff } from "./compiler/parser.ts";
import { createHost } from "./runtime/host.ts";
import { execute } from "./runtime/executor.ts";
import { err, ok } from "./types.ts";
import type { Error, Result } from "./types.ts";

/**
 * Orchestrates the pipeline: compile (parse, check, emit), execute, then
 * map the program's value to a Result.
 * @param tuffSource - the program text
 * @param args - additional command-line arguments
 * @returns the program's exit code, or an error
 */
export function executeTuff(
  tuffSource: string,
  ...args: string[]
): Result<number, Error> {
  const parsed = parseTuff(tuffSource);
  if (!parsed.isOk) return err(parsed.error);
  const checked = checkProgram(tuffSource, parsed.value);
  if (!checked.isOk) return err(checked.error);
  const host = createHost(args);
  const ran = execute(emitProgram(checked.value), host);
  if (!ran.isOk) return err(ran.error);

  const programValue = ran.value;
  // A program with no value exits with the code process.exit set.
  const value = programValue === undefined ? host.getExitCode() : programValue;
  // A boolean value converts C-style: true exits 1, false exits 0.
  if (typeof value === "boolean") return ok(value ? 1 : 0);
  if (typeof value === "number" && Number.isInteger(value)) return ok(value);
  const evaluated =
    typeof value === "number"
      ? String(value)
      : `a value of type ${typeof value}`;
  return err({
    kind: "type",
    message: `The Tuff program's value must be a finite integer, but it evaluated to ${evaluated}`,
    context: `executeTuff running the Tuff program: ${tuffSource}`,
    purpose:
      "A Tuff program's value is its exit code, so it must be a finite integer",
    fix: "Make the Tuff program evaluate to a finite integer",
  });
}