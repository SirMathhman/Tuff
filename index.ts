import { err, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  const values: number[] = [];
  for (const term of tuffSource.split("+")) {
    const trimmed = term.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      return err({
        what: `Unsupported Tuff source: ${JSON.stringify(tuffSource)}`,
        where: "index.ts: interpretTuff",
        why: "Tuff source must be integer literals separated by '+', such as 1 or 1 + 2, with optional whitespace.",
        how: 'Pass a string of optionally negative integers joined by "+", e.g. interpretTuff("1 + 2").',
      });
    }
    values.push(Number(trimmed));
  }
  return ok(values.reduce((sum, value) => sum + value, 0));
}
