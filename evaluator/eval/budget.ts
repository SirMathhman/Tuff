import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { Result } from "../../core/result.ts";

/** The most loop-body runs one whole program may make, so a loop that never ends returns an error instead of hanging. */
export const MAX_ITERATIONS = 1_000_000;

/** The loop-body runs spent so far by every while loop in one program. */
export interface RunState {
  /** Body runs made so far. */
  iterations: number;
}

/**
 * Reports a while loop that would run past the program's iteration budget.
 * @param position Zero-based source index of the while keyword.
 * @returns A failed Result describing the exhausted budget.
 */
export function budgetExhausted(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The while loop runs more than ${MAX_ITERATIONS} iterations.`,
    context: `the "while" at position ${position}`,
    why: "A loop whose condition never becomes false would never end, so the whole program has one iteration budget.",
    fix: "Make the condition false sooner by changing a value the body assigns.",
  });
}

