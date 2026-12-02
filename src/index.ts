import { andThen, err, ok, type Result } from "./shared/result";
import type { ProjectError } from "./shared/errors";
import { tokenize } from "./tokenize/tokenize";
import { parseProgram } from "./parse/parse";
import { checkProgram } from "./check/typecheck";
import { evaluateProgram } from "./evaluate/evaluate";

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
