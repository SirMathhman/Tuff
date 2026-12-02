import { andThen, err, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";
import { tokenize } from "./tokenize.ts";
import { parseTokens } from "./parse.ts";

// The public entry point: tokenize the source, then parse and evaluate the tokens.
export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  const result = andThen(tokenize(tuffSource), (tokens) => parseTokens(tokens));
  if (!result.ok) {
    return err({
      ...result.error,
      what: `Unsupported Tuff source ${JSON.stringify(tuffSource)}: ${result.error.what}`,
    });
  }
  return ok(result.value);
}
