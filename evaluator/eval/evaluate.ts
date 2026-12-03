import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { Body, ChainExpr, CompareExpr, Expr, IfExpr, LetStatement, MatchExpr, NegateExpr, NotExpr, Operand, Statement } from "../ast/ast.ts";
import { type RunState } from "./budget.ts";
import { structAsScalar } from "./collection/aggregate";
import { arrayAsScalar, elementRead } from "./collection/array";
import { assignPlace, fieldRead } from "./collection/place";
import { aggregateDeclaration } from "./collection/struct";
import { executeBlock, executeIf, executeWhile, storeBody, type Steps } from "./control.ts";
import { isValue } from "./is.ts";
import { exitCodeOf, variantOf } from "./enum.ts";
import { callScalar, storedValue, type Evaluators } from "./function.ts";
import { isReference, lookup, type Env, type Evaluate, type Scope } from "./runtime/env";
import { applyLink, booleanOf, compareScalars, negateValue, sameScalar } from "./runtime/operators";
import { conformed, dereferenceValue, missingName, nameValue } from "./store.ts";

/**
 * Evaluates a chain of operands joined by operators of one level, left to right.
 * @param expr The chain: a first operand and the links that follow it.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns Ok with the folded value, or Err describing the failure.
 */
function chainValue(expr: ChainExpr, env: Env, run: RunState): Result<Operand, TuffError> {
  const first = evaluateExpr(expr.first, env, run);
  if (!first.ok) return first;
  let value = first.value;

  for (const link of expr.links) {
    const right = evaluateExpr(link.operand, env, run);
    if (!right.ok) return right;
    const next = applyLink(value, right.value, link);
    if (!next.ok) return next;
    value = next.value;
  }
  return { ok: true, value };
}

/**
 * Evaluates a conditional: its condition, then only the branch the condition selects.
 * @param expr The conditional.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns Ok with the selected branch's value, or Err describing the failure.
 */
function conditionalValue(expr: IfExpr, env: Env, run: RunState): Result<Operand, TuffError> {
  const condition = evaluateExpr(expr.condition, env, run);
  if (!condition.ok) return condition;
  const selected = booleanOf(condition.value, expr.position, "if");
  if (!selected.ok) return selected;
  return evaluateExpr(selected.value ? expr.then : expr.otherwise, env, run);
}

/**
 * Evaluates a match: its scrutinee, then only the body of the first case whose pattern matches.
 * @param expr The match expression.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns Ok with the chosen body's value, or Err describing the failure.
 */
function matchValue(expr: MatchExpr, env: Env, run: RunState): Result<Operand, TuffError> {
  const scrutinee = evaluateExpr(expr.scrutinee, env, run);
  if (!scrutinee.ok) return scrutinee;
  const chosen = expr.cases.find((c) => c.pattern === "_" || sameScalar(c.pattern, scrutinee.value));

  if (chosen === undefined) {
    return internalError(expr.position, {
      message: "No case of the match matches the value.",
      context: `the match at position ${expr.position}`,
      why: "The validator requires a _ case, or both boolean cases, so every value should match; this means the AST is inconsistent.",
      fix: "Add a case with _ to the match.",
    });
  }
  return evaluateExpr(chosen.body, env, run);
}

/**
 * Evaluates a comparison: both operands, then the comparison itself.
 * @param expr The comparison.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @returns Ok with the boolean, or Err describing the failure.
 */
function comparedValue(expr: CompareExpr, env: Env, run: RunState): Result<Operand, TuffError> {
  const left = evaluateExpr(expr.left, env, run);
  if (!left.ok) return left;
  const right = evaluateExpr(expr.right, env, run);
  if (!right.ok) return right;
  return compareScalars(left.value, right.value, expr.op, expr.position);
}

/**
 * Evaluates a negation of a number, which keeps the operand's type.
 * @param expr The negation.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @returns Ok with the negated value, or Err if it is outside the operand's range.
 */
function negatedValue(expr: NegateExpr, env: Env, run: RunState): Result<Operand, TuffError> {
  const inner = evaluateExpr(expr.operand, env, run);
  if (!inner.ok) return inner;
  return negateValue(inner.value, expr.position);
}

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
      return { ok: true, value: variantOf(expr) };
    case "structLiteral":
      return structAsScalar(expr.position, "The struct literal");
    case "call":
      return callScalar(expr, env, run, evaluators);
    case "deref":
      return dereferenceValue(expr.name, expr.position, env);

    case "negate":
      return negatedValue(expr, env, run);

    case "not":
      return notValue(expr, env, run);
    case "chain":
      return chainValue(expr, env, run);

    case "is":
      return isValue(expr, (operand) => evaluateExpr(operand, env, run));
    case "compare":
      return comparedValue(expr, env, run);
    case "block":
      return evaluateBody(expr.body, env, run);

    case "if":
      return conditionalValue(expr, env, run);
    case "match":
      return matchValue(expr, env, run);
    case "array":
      return arrayAsScalar(expr.position, "The array literal");
  }
}

/**
 * Evaluates a logical negation of a boolean.
 * @param expr The negation.
 * @param env The blocks being evaluated, outermost first.
 * @param run The loop budget shared by the run.
 * @returns Ok with the negated boolean, or Err if the operand is not a boolean.
 */
function notValue(expr: NotExpr, env: Env, run: RunState): Result<Operand, TuffError> {
  const inner = evaluateExpr(expr.operand, env, run);
  if (!inner.ok) return inner;
  const boolean = booleanOf(inner.value, expr.position, "!");
  if (!boolean.ok) return boolean;
  return { ok: true, value: !boolean.value };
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

  if (statement.kind === "assignPlace") return assignPlace(statement, env, evaluatorOf(env, run));

  if (statement.kind === "struct") {
    scope.set(statement.name, { value: { kind: "definition", name: statement.name, fields: statement.fields } });
    return { ok: true, value: null };
  }
  if (statement.kind === "enum" || statement.kind === "typeAlias") return { ok: true, value: null };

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
  aggregate: (expr, annotation, position, env, run) => aggregateDeclaration(expr, annotation, position, env, evaluatorOf(env, run)),
  body: (body, annotation, position, env, run) => storeBody(body, annotation, position, env, run, steps, evaluators),
};

/**
 * Gives the array helpers a way to evaluate expressions in the current blocks and loop budget.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns A function that evaluates one expression to a scalar.
 */
function evaluatorOf(env: Env, run: RunState): Evaluate {
  return (expr) => evaluateExpr(expr, env, run);
}

