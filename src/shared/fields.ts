import type { ProjectError } from "./errors";
import { ok, type Result } from "./result";

// Follows the fields from a start value, one after another. Each stage supplies its own step, which reads one field of
// a value, so the checker walks types and the evaluator walks values by the same rule. The first failing step ends the walk.
export function walkFields<T>(start: T, fields: readonly string[], step: (value: T, field: string) => Result<T, ProjectError>): Result<T, ProjectError> {
  let value = start;
  for (const field of fields) {
    const next = step(value, field);
    if (!next.ok) return next;
    value = next.value;
  }
  return ok(value);
}
