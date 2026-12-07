/** Maximum expression nesting depth allowed. */
export const MAX_DEPTH = 200;

/**
 * Maximum number of iterations a single loop may execute.
 * Distinct from MAX_DEPTH: this bounds total work, not nesting depth.
 */
export const MAX_ITERATIONS = 1_000_000;

/** A budget tracker for limiting recursion depth. */
export interface DepthBudget {
  /** The current depth counter. */
  depth: number;
}

/**
 * Creates a new depth budget tracker.
 * @returns A fresh depth budget with zero depth.
 */
export function createDepthBudget(): DepthBudget {
  return { depth: 0 };
}

/**
 * Enters a new nesting level. Returns false if the depth limit is exceeded.
 * @param budget - The depth budget to update.
 * @returns True if within the depth limit, false otherwise.
 */
export function depthEnter(budget: DepthBudget): boolean {
  budget.depth++;
  return budget.depth <= MAX_DEPTH;
}

/**
 * Exits the current nesting level.
 * @param budget - The depth budget to update.
 */
export function depthExit(budget: DepthBudget): void {
  budget.depth--;
}
