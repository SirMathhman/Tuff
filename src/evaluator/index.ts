/**
 * Evaluates a parsed Tuff program to its value.
 *
 * @param program - The program to evaluate.
 * @param env - The variable environment inherited from the enclosing scope.
 * @returns The program's value on success, or an eval diagnostic.
 * @purpose Public entry point of the evaluator; the rules live in core.ts so this module stays a thin re-export.
 */
export { evaluateProgram } from "./core.ts";

/**
 * A runtime value Tuff can hold.
 *
 * @purpose Re-exported so callers of the evaluator name its result type without reaching into types.ts.
 */
export type { Value } from "./types.ts";
