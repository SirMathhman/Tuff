import type { ArrayNode, Expr, TypeMap, ValueNode } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import type { } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
import { newScope, type ArrayValue, type Scope, type Value } from "../shared/scope";
import { type Operand } from "../shared/types";

// Every pass through a loop body, in any loop and at any nesting depth, uses one step of this shared budget.
// Once it is spent, the next pass is reported as an error, so nested loops cannot multiply the work.
export const MAX_LOOP_STEPS = 100000;

// A loop or while that is running. Each pass through a loop body fills breakValues, and a 'break' that
// actually runs sets exited, which ends the loop once the pass finishes. A loop yields the value of its
// break (exit); a while has no value and its breaks carry none.
export type LoopFrame = {
  breakValues: Operand[];
  exited: boolean;
  exit: Operand | undefined;
  readonly outer: LoopFrame | undefined;
};

// A loop or while that is running. Each pass through a loop body fills breakValues, and a 'break' that
// actually runs sets exited, which ends the loop once the pass finishes. A loop yields the value of its
// break (exit); a while has no value and its breaks carry none.
// The state of one evaluation, passed to every rule.
export type Evaluator = {
  scope: Scope;
  // True while evaluating an operand whose effects are not performed: its writes and breaks are checked but skipped.
  skipping: boolean;
  // The innermost running loop, or undefined outside every loop.
  loop: LoopFrame | undefined;
  // Loop passes performed so far, counted against MAX_LOOP_STEPS.
  steps: number;
  // Calls in progress, counted against MAX_CALL_DEPTH.
  depth: number;
  // The static types the checker found for nodes that need a run-time range check.
  readonly types: TypeMap;
  // Entry points into the expression rules, which live in evaluate.ts. Statement rules reach expressions
  // through these, so evalStatements.ts never imports evaluate.ts.
  readonly rules: {
    readonly expr: (e: Evaluator, node: Expr) => Result<Operand, ProjectError>;
    readonly array: (e: Evaluator, node: ArrayNode) => Result<ArrayValue, ProjectError>;
    readonly call: (e: Evaluator, name: string, args: readonly ValueNode[]) => Result<Value, ProjectError>;
    // A struct literal or a field read, which yields a value of any kind.
    readonly struct: (e: Evaluator, node: Expr) => Result<Value, ProjectError>;
  };
};

// Runs an operand with the skipping flag set when its effects must not be performed; the flag is restored afterwards.
export function withSkipping<T>(e: Evaluator, skip: boolean, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  const previous = e.skipping;
  e.skipping = previous || skip;
  const result = run();
  e.skipping = previous;
  return result;
}

// Runs an operand with the skipping flag set when its effects must not be performed; the flag is restored afterwards.
// Runs a body in a fresh scope, so its bindings are visible only inside it.
export function inScope<T>(e: Evaluator, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  const outer = e.scope;
  e.scope = newScope(outer);
  const result = run();
  e.scope = outer;
  return result;
}

// Writes are not performed while skipping, or after a 'break' in the current or an enclosing loop has run.
export function suppressed(e: Evaluator): boolean {
  return e.skipping || chainExited(e.loop);
}

// Writes are not performed while skipping, or after a 'break' in the current or an enclosing loop has run.

export function chainExited(frame: LoopFrame | undefined): boolean {
  for (let current = frame; current !== undefined; current = current.outer) {
    if (current.exited) return true;
  }
  return false;
}

// Counts one loop pass against the shared budget, which every loop and while statement draws on.
// Calls nest at most this deep, so recursion is reported as a limit error before the call stack is exhausted.
export const MAX_CALL_DEPTH = 256;

// Counts one loop pass against the budget.
export function spendStep(e: Evaluator): Result<void, ProjectError> {
  return spendSteps(e, 1);
}

// Counts work against the budget shared by all loops: a loop pass counts one, and each array element copied or built counts one.
export function spendSteps(e: Evaluator, count: number): Result<void, ProjectError> {
  if (e.steps + count > MAX_LOOP_STEPS) {
    return err({
      code: "limit",
      what: `loop steps exceed the budget of ${MAX_LOOP_STEPS} passes for the whole program`,
      where: "evaluate.ts: spendStep",
      why: "A loop that never reaches a break would run forever, so the interpreter stops all loops together after a fixed number of passes.",
      how: "Make the loops reach a break sooner, or reduce how many times they run.",
    });
  }
  e.steps += count;
  return ok(undefined);
}

export function unknownVariable(name: string, where: string): Result<never, ProjectError> {
  return err({
    code: "name",
    what: `unknown variable ${JSON.stringify(name)}`,
    where,
    why: "A variable can be used only after it is declared in the current block or an enclosing one, and no such binding exists.",
    how: `Declare it first with 'let ${name} = <expression>;' in this block or an enclosing one.`,
  });
}
