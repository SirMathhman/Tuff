import { checkProgram } from "./compiler/checker.ts";
import { emitProgram } from "./compiler/emitter.ts";
import { parseTuff } from "./compiler/parser.ts";
import { createHost } from "./runtime/host.ts";
import { execute } from "./runtime/executor.ts";
import { err, ok } from "./types.ts";
import type { Error, Result } from "./types.ts";

// Orchestrates the pipeline: compile (parse, check, emit), execute, then
// map the program's value to a Result.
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
  if (typeof programValue === "number" && Number.isInteger(programValue))
    return ok(programValue);
  // A program with no value exits with the code process.exit set.
  if (programValue === undefined) return ok(host.getExitCode());
  const evaluated =
    typeof programValue === "number"
      ? String(programValue)
      : `a value of type ${typeof programValue}`;
  return err({
    kind: "type",
    message: `The Tuff program's value must be a finite integer, but it evaluated to ${evaluated}`,
    context: `executeTuff running the Tuff program: ${tuffSource}`,
    purpose:
      "A Tuff program's value is its exit code, so it must be a finite integer",
    fix: "Make the Tuff program evaluate to a finite integer",
  });
}