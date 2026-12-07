/** Maximum expression nesting depth allowed. */
export const MAX_DEPTH = 200;

/** Maximum function lowering chain depth, sized above the runtime cap. */
export const MAX_CALL_CHAIN_DEPTH = 1024;

/** A budget tracker for limiting recursion depth. */
export interface DepthBudget {
  /** The current depth counter. */
  depth: number;
  /** The depth this budget permits. */
  max: number;
}

/**
 * Creates a new depth budget tracker.
 * @param max - The depth limit this budget enforces. Defaults to expression nesting.
 * @returns A fresh depth budget with zero depth.
 */
export function createDepthBudget(max = MAX_DEPTH): DepthBudget {
  return { depth: 0, max };
}

/**
 * Enters a new nesting level. Returns false if the depth limit is exceeded.
 * @param budget - The depth budget to update.
 * @returns True if within the depth limit, false otherwise.
 */
export function depthEnter(budget: DepthBudget): boolean {
  budget.depth++;
  return budget.depth <= budget.max;
}

/**
 * Exits the current nesting level.
 * @param budget - The depth budget to update.
 */
export function depthExit(budget: DepthBudget): void {
  budget.depth--;
}
