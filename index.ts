import { andThen, err, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";
import { tokenize } from "./tokenize.ts";
import { parseProgram } from "./parse.ts";
import { checkProgram } from "./typecheck.ts";
import { evaluateProgram } from "./evaluate.ts";

// The public entry point: tokenize the source, parse the tokens into a tree, check the types, then evaluate the tree.
export function interpretTuff(tuffSource: string): Result<number | bigint, ProjectError> {
  const tokens = tokenize(tuffSource);
  const parsed = andThen(tokens, (list) => parseProgram(list));
  const result = andThen(parsed, (program) => andThen(checkProgram(program), (types) => evaluateProgram(program, types)));
  if (!result.ok) {
    return err({
      ...result.error,
      what: `Unsupported Tuff source ${JSON.stringify(tuffSource)}: ${result.error.what}`,
    });
  }
  return ok(result.value);
}
