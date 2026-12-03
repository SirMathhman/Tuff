import { type Result } from "../../core/result.ts";
import type { TuffError } from "../../core/tuff-error.ts";
import type { BlockStatement, Expr, IfStatement, Operand, Statement, WhileStatement } from "../ast/ast.ts";
import { budgetExhausted, MAX_ITERATIONS, type RunState } from "./budget.ts";
import { type Env, type Scope } from "./runtime/env";
import { booleanOf } from "./runtime/operators";

/**
 * The expression and statement runners that the control functions call, passed in so this module does not import evaluate.ts.
 */
export interface Steps {
  /** Evaluates one expression. */
  expr: (expr: Expr, env: Env, run: RunState) => Result<Operand, TuffError>;
  /** Runs one statement in the innermost scope. */
  statement: (statement: Statement, env: Env, scope: Scope, run: RunState) => Result<null, TuffError>;
}

/**
 * Runs a block statement: its statements in a new scope, with no value.
 * @param statement The block statement.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @param steps The expression and statement runners.
 * @returns Ok when the block ran, or Err describing the failure.
 */
export function executeBlock(statement: BlockStatement, env: Env, run: RunState, steps: Steps): Result<null, TuffError> {
  const scope: Scope = new Map();
  env.push(scope);

  for (const inner of statement.statements) {
    const done = steps.statement(inner, env, scope, run);
    if (!done.ok) return done;
  }
  env.pop();
  return { ok: true, value: null };
}

/**
 * Runs an if statement: its condition, then only the block that the condition selects.
 * @param statement The if statement.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @param steps The expression and statement runners.
 * @returns Ok when the selected block ran, or Err describing the failure.
 */
export function executeIf(statement: IfStatement, env: Env, run: RunState, steps: Steps): Result<null, TuffError> {
  const test = steps.expr(statement.condition, env, run);
  if (!test.ok) return test;
  const selected = booleanOf(test.value, statement.position, "if");
  if (!selected.ok) return selected;
  return executeBlock(selected.value ? statement.then : statement.otherwise, env, run, steps);
}

/**
 * Evaluates the condition of a while loop, which must be a boolean.
 * @param statement The while statement.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @param steps The expression and statement runners.
 * @returns Ok with the condition's value, or Err describing the failure.
 */
function whileHolds(statement: WhileStatement, env: Env, run: RunState, steps: Steps): Result<boolean, TuffError> {
  const test = steps.expr(statement.condition, env, run);
  if (!test.ok) return test;
  return booleanOf(test.value, statement.position, "while");
}

/**
 * Runs a while loop: its condition, then its body, until the condition is false or the budget is spent.
 * @param statement The while statement.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @param steps The expression and statement runners.
 * @returns Ok when the loop ends, or Err describing the failure.
 */
export function executeWhile(statement: WhileStatement, env: Env, run: RunState, steps: Steps): Result<null, TuffError> {
  let holds = whileHolds(statement, env, run, steps);

  while (holds.ok && holds.value) {
    if (run.iterations >= MAX_ITERATIONS) return budgetExhausted(statement.position);
    run.iterations++;
    const ran = executeBlock(statement.body, env, run, steps);
    if (!ran.ok) return ran;
    holds = whileHolds(statement, env, run, steps);
  }
  if (!holds.ok) return holds;
  return { ok: true, value: null };
}


