import { err, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  if (!/^\s*-?\d+(?:\s*[+-]\s*\d+)*\s*$/.test(tuffSource)) {
    return err({
      what: `Unsupported Tuff source: ${JSON.stringify(tuffSource)}`,
      where: "index.ts: interpretTuff",
      why: "Tuff source must be integer literals joined by '+' or '-', such as 1, 1 + 2 or 2 + 3 - 4, with optional whitespace.",
      how: 'Pass a string of integers joined by "+" or "-", e.g. interpretTuff("2 + 3 - 4").',
    });
  }
  // Each term is an optional sign followed by digits; the sign applies to its own term.
  const terms = tuffSource.match(/[+-]?\s*\d+/g) ?? [];
  return ok(terms.reduce((sum, term) => sum + Number(term.replace(/\s/g, "")), 0));
}
