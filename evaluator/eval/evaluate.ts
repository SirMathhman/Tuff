import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { AssignStatement, Body, Expr, LetStatement, Operand, Statement } from "../ast/ast.ts";
import { type RunState } from "./budget.ts";
import { chainValue, conditionalValue, matchValue, comparedValue, negatedValue, notValue } from "./operations.ts";
import { defect, structAsScalar } from "./collection/aggregate";
import { arrayAsScalar, elementRead } from "./collection/array";
import { assignPlace, fieldRead } from "./collection/place";
import { aggregateDeclaration } from "./collection/struct";
import { executeBlock, executeIf, executeWhile, storeBody, type Steps } from "./control.ts";
import { isValue } from "./type/is";
import { exitCodeOf, variantOf } from "./enum.ts";
import { callScalar, storedValue, type Evaluators } from "./function.ts";
import { isFunction, isReference, lookup, type Env, type Evaluate, type Scope, type Stored } from "./runtime/env";
import { conformed, dereferenceValue, missingName, nameValue } from "./store.ts";

/**
 * Evaluates one expression. A conditional evaluates only the branch that its condition selects.
 * @param expr The expression to evaluate.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @returns Ok with the value, or Err describing the failure.
 */
export function evaluateExpr(expr: Expr, env: Env, run: RunState): Result<Operand, TuffError> {
  switch (expr.kind) {
    case "literal":
      return { ok: true, value: expr.value };

    case "name":
      return nameValue(expr, env);
    case "this":
      return structAsScalar(expr.position, "this");
    case "index":
      return elementRead(expr, env, evaluatorOf(env, run));
    case "field":
      return fieldRead(expr, env);
    case "variant":
      return { ok: true, value: variantOf(expr, env) };
    case "structLiteral":
      return structAsScalar(expr.position, "The struct literal");
    case "call":
      return callScalar(expr, env, run, evaluators);
    case "deref":
      return dereferenceValue(expr.name, expr.position, env);

    case "negate":
      return negatedValue(expr, evaluatorOf(env, run));

    case "not":
      return notValue(expr, evaluatorOf(env, run));
    case "chain":
      return chainValue(expr, evaluatorOf(env, run));

    case "is":
      return isValue(expr, env, run, evaluators);
    case "compare":
      return comparedValue(expr, evaluatorOf(env, run));
    case "block":
      return evaluateBody(expr.body, env, run);

    case "if":
      return conditionalValue(expr, evaluatorOf(env, run));
    case "match":
      return matchValue(expr, evaluatorOf(env, run));
    case "array":
      return arrayAsScalar(expr.position, "The array literal");
    case "fn":
      return defect(expr.position, "A function written as a value is not a single number, boolean or enum value.", "Call the function, or hold it in a name declared with a function type.");
  }
}

/**
 * Declares a name with a let statement: a reference, an array, or a scalar converted to its annotated type.
 * @param statement The let statement.
 * @param env The blocks being evaluated, outermost first.
 * @param scope The innermost block, which receives the name.
 * @param run The loop budget shared by the run.
 * @returns Ok when the name is bound, or Err describing the failure.
 */
function declare(statement: LetStatement, env: Env, scope: Scope, run: RunState): Result<null, TuffError> {
  if (statement.value.kind === "ref") {
    const target = lookup(env, statement.value.name);
    if (target === undefined) return missingName(statement.value.position, statement.value.name);
    scope.set(statement.name, { value: { kind: "reference", target, mutable: statement.value.mutable } });
    return { ok: true, value: null };
  }

  const value = storedValue(statement.value, statement.annotation, statement.position, env, run, evaluators);
  if (!value.ok) return value;
  scope.set(statement.name, { value: value.value });
  return { ok: true, value: null };
}

/**
 * Runs one statement in the innermost block.
 * @param statement The statement to run.
 * @param env The blocks being evaluated, outermost first.
 * @param scope The innermost block, which receives declared names.
 * @param run The loop budget shared by the run.
 * @returns Ok when the statement ran, or Err describing the failure.
 */
export function execute(statement: Statement, env: Env, scope: Scope, run: RunState): Result<null, TuffError> {
  if (statement.kind === "block") return executeBlock(statement, env, run, steps);
  if (statement.kind === "if") return executeIf(statement, env, run, steps);
  if (statement.kind === "while") return executeWhile(statement, env, run, steps);
  if (statement.kind === "assignPlace") return assignPlace(statement, env, evaluatorOf(env, run), storedOf(statement.position, env, run));
  if (statement.kind === "assign" && holdsFunction(statement.name, env)) return assignFunction(statement, env, run);

  if (statement.kind === "struct") {
    scope.set(statement.name, { value: { kind: "definition", name: statement.name, fields: statement.fields, declaration: statement, scope: [...env] } });
    return { ok: true, value: null };
  }

  if (statement.kind === "enum") {
    scope.set(statement.name, { value: { kind: "enumeration", declaration: statement } });
    return { ok: true, value: null };
  }
  if (statement.kind === "typeAlias") return { ok: true, value: null };

  if (statement.kind === "let") return declare(statement, env, scope, run);

  if (statement.kind === "fn") {
    scope.set(statement.name, { value: { kind: "function", declaration: statement, captured: [...env] } });
    return { ok: true, value: null };
  }

  const value = evaluateExpr(statement.value, env, run);
  if (!value.ok) return value;
  const binding = lookup(env, statement.name);
  if (binding === undefined) return missingName(statement.position, statement.name);

  if (statement.kind === "assign") {
    const stored = conformed(binding.value, value.value, statement.position);
    if (!stored.ok) return stored;
    binding.value = stored.value;
    return { ok: true, value: null };
  }

  if (!isReference(binding.value)) {
    return internalError(statement.position, {
      message: `Name "${statement.name}" does not hold a reference, so "*" has nothing to assign through.`,
      context: `the assignment "*${statement.name} = ..." at position ${statement.position}`,
      why: "Only a name bound to a reference can be assigned through with *.",
      fix: `Assign to "${statement.name}" directly, or bind a reference with let r = &mut ${statement.name};.`,
    });
  }
  const stored = conformed(binding.value.target.value, value.value, statement.position);
  if (!stored.ok) return stored;
  binding.value.target.value = stored.value;
  return { ok: true, value: null };
}

/**
 * Reports whether a name holds a function value, so that assigning to it stores a function rather than a scalar.
 * @param name The name.
 * @param env The blocks being evaluated.
 * @returns True if the innermost binding of the name holds a function.
 */
function holdsFunction(name: string, env: Env): boolean {
  const binding = lookup(env, name);
  return binding !== undefined && isFunction(binding.value);
}

/**
 * Stores a function value in a let mut name that holds a function, such as `func = sub;`.
 * @param statement The assignment.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop and call budget shared by the run.
 * @returns Ok when the name is updated, or Err describing the failure.
 */
function assignFunction(statement: AssignStatement, env: Env, run: RunState): Result<null, TuffError> {
  const binding = lookup(env, statement.name);
  if (binding === undefined) return missingName(statement.position, statement.name);
  const value = storedValue(statement.value, undefined, statement.position, env, run, evaluators);
  if (!value.ok) return value;
  binding.value = value.value;
  return { ok: true, value: null };
}

/**
 * Evaluates a body: its statements in order, then its final expression, in a new block.
 * @param body The statements and final expression.
 * @param env The enclosing blocks, outermost first.
 * @param run The loop budget shared by the run.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
export function evaluateBody(body: Body, env: Env, run: RunState): Result<Operand, TuffError> {
  const scope: Scope = new Map();
  env.push(scope);

  for (const statement of body.statements) {
    const done = execute(statement, env, scope, run);
    if (!done.ok) return done;
  }

  const result = evaluateExpr(body.result, env, run);
  env.pop();
  return result;
}

/**
 * Evaluates a whole program. A boolean result is an exit code of 1 for true and 0 for false.
 * @param body The parsed program.
 * @returns Ok with the exit code, or Err describing the failure.
 */
export function evaluateProgram(body: Body): Result<number, TuffError> {
  const result = evaluateBody(body, [], { iterations: 0, depth: 0 });
  if (!result.ok) return result;
  return exitCodeOf(result.value);
}

const steps: Steps = { expr: evaluateExpr, statement: execute };

/** The evaluators that function calls use to evaluate their arguments and bodies. */
const evaluators: Evaluators = {
  scalar: evaluateExpr,
  aggregate: (expr, annotation, position, env, run) => aggregateDeclaration(expr, annotation, position, env, evaluatorOf(env, run), storedOf(position, env, run)),
  body: (body, annotation, position, env, run) => storeBody(body, annotation, position, env, run, steps, evaluators),
};

/**
 * Gives a way to evaluate a call stored by a declaration or field in the current blocks, with the loop and call budget.
 * @param position Zero-based source index of the declaration or field.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns A function that evaluates one expression to the value it stores.
 */
function storedOf(position: number, env: Env, run: RunState): Stored {
  return (expr) => storedValue(expr, undefined, position, env, run, evaluators);
}

/**
 * Gives the array helpers a way to evaluate expressions in the current blocks and loop budget.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns A function that evaluates one expression to a scalar.
 */
function evaluatorOf(env: Env, run: RunState): Evaluate {
  return (expr) => evaluateExpr(expr, env, run);
}

