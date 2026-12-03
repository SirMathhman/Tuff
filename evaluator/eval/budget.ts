import type { Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";

/** The most loop-body runs one whole program may make, so a loop that never ends returns an error instead of hanging. */
export const MAX_ITERATIONS = 1_000_000;

/** The deepest chain of function calls one program may make, so a function that calls itself forever returns an error. */
export const MAX_CALL_DEPTH = 200;

/** The loop-body runs spent so far by every while loop in one program, and the function calls now in progress. */
export interface RunState {
  /** Body runs made so far. */
  iterations: number;
  /** Function calls in progress, innermost last. */
  depth: number;
}

/**
 * Reports a function call that would run past the program's budget, which loop runs and calls share.
 * @param position Zero-based source index of the call.
 * @param name The function's name.
 * @returns A failed Result describing the exhausted budget.
 */
export function callBudgetExhausted(position: number, name: string): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The call to "${name}" would exceed the program's budget of ${MAX_ITERATIONS} loop runs and calls.`,
    context: `the call to "${name}" at position ${position}`,
    why: "Each call and each loop run counts against one budget, so a function that calls itself many times in a row would never finish.",
    fix: "Reduce the number of calls or loop runs, for example by making the recursion reach its base case sooner.",
  });
}

/**
 * Reports a call that would nest deeper than the program's call-depth limit.
 * @param position Zero-based source index of the call.
 * @param name The function's name.
 * @returns A failed Result describing the exceeded depth.
 */
export function callDepthExceeded(position: number, name: string): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The call to "${name}" nests more than ${MAX_CALL_DEPTH} calls deep.`,
    context: `the call to "${name}" at position ${position}`,
    why: "A function that calls itself without reaching a base case would never return, so calls nest up to a fixed depth.",
    fix: "Make the recursion reach its base case sooner, so fewer calls are nested.",
  });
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

