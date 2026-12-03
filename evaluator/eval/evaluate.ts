import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { Body, ChainExpr, CompareExpr, Expr, IfExpr, MatchExpr, NegateExpr, Scalar, Statement } from "../ast/ast.ts";
import { type Env, isReference, lookup, type Scope, type Value } from "./env.ts";
import { applyLink, booleanOf, compareScalars, convertTo, negateValue, sameScalar, annotatedValue } from "./operators.ts";
import { type RunState } from "./budget.ts";
import { executeBlock, executeIf, executeWhile, type Steps } from "./control.ts";

/**
 * Reports a name with no binding at evaluation time. The validator checks every name, so this means the AST is inconsistent.
 * @param position Zero-based source index of the name.
 * @param name The name that could not be found.
 * @returns A failed Result describing the missing name.
 */
function missingName(position: number, name: string): Result<never, TuffError> {
  return internalError(position, {
    message: `Name "${name}" has no binding when the expression is evaluated.`,
    context: `the name "${name}" at position ${position}`,
    why: "The validator checks that every name is declared before it is used, so the binding should exist here.",
    fix: `Declare "${name}" with let in this block or an enclosing one before using it.`,
  });
}

/**
 * Evaluates a dereference `*name`: the scalar that the reference held by the name points at.
 * @param name The name holding the reference.
 * @param position Zero-based source index of the name.
 * @param env The blocks being evaluated.
 * @returns Ok with the referenced scalar, or Err if the name does not hold a reference to a scalar.
 */
function dereferenceValue(name: string, position: number, env: Env): Result<Scalar, TuffError> {
  const binding = lookup(env, name);
  if (binding === undefined) return missingName(position, name);

  if (!isReference(binding.value)) {
    return internalError(position, {
      message: `Name "${name}" does not hold a reference, so "*" has nothing to read.`,
      context: `the "*" applied to "${name}" at position ${position}`,
      why: "Only a name bound to a reference can be dereferenced.",
      fix: `Remove the "*", or bind a reference to it with let r = &${name};.`,
    });
  }
  const target = binding.value.target.value;

  if (isReference(target)) {
    return internalError(position, {
      message: `Name "${name}" refers to a reference, and only a value can be read here.`,
      context: `the "*" applied to "${name}" at position ${position}`,
      why: "A reference points at a value, and a reference to a reference cannot be read as a value.",
      fix: "Point the reference at a binding that holds a value.",
    });
  }
  return { ok: true, value: target };
}

/**
 * Evaluates a chain of operands joined by operators of one level, left to right.
 * @param expr The chain: a first operand and the links that follow it.
 * @param env The blocks being evaluated.
 * @param run The loop budget shared by the run.
 * @returns Ok with the folded value, or Err describing the failure.
 */
function chainValue(expr: ChainExpr, env: Env, run: RunState): Result<Scalar, TuffError> {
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
function conditionalValue(expr: IfExpr, env: Env, run: RunState): Result<Scalar, TuffError> {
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
function matchValue(expr: MatchExpr, env: Env, run: RunState): Result<Scalar, TuffError> {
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
function comparedValue(expr: CompareExpr, env: Env, run: RunState): Result<Scalar, TuffError> {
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
function negatedValue(expr: NegateExpr, env: Env, run: RunState): Result<Scalar, TuffError> {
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
function evaluateExpr(expr: Expr, env: Env, run: RunState): Result<Scalar, TuffError> {
  switch (expr.kind) {
    case "literal":
      return { ok: true, value: expr.value };

    case "name": {
      const binding = lookup(env, expr.name);
      if (binding === undefined) return missingName(expr.position, expr.name);

      if (isReference(binding.value)) {
        return internalError(expr.position, {
          message: `Name "${expr.name}" holds a reference, and a reference cannot be used as a value.`,
          context: `the name "${expr.name}" at position ${expr.position}`,
          why: "A reference is an alias, not a value, so it cannot be combined with other values.",
          fix: `Read the value it points to with *${expr.name}.`,
        });
      }
      return { ok: true, value: binding.value };
    }
    case "deref":
      return dereferenceValue(expr.name, expr.position, env);

    case "negate":
      return negatedValue(expr, env, run);

    case "not": {
      const inner = evaluateExpr(expr.operand, env, run);
      if (!inner.ok) return inner;
      const boolean = booleanOf(inner.value, expr.position, "!");
      if (!boolean.ok) return boolean;
      return { ok: true, value: !boolean.value };
    }
    case "chain":
      return chainValue(expr, env, run);

    case "compare":
      return comparedValue(expr, env, run);
    case "block":
      return evaluateBody(expr.body, env, run);

    case "if":
      return conditionalValue(expr, env, run);
    case "match":
      return matchValue(expr, env, run);
  }
}

/**
 * Converts a value to the type of the binding it is stored in, so a variable keeps the type of its declaration.
 * @param current What the binding holds now.
 * @param value The value being stored.
 * @param position Zero-based source index of the assignment.
 * @returns Ok with the value to store, or Err if it is outside the binding's range.
 */
function conformed(current: Value, value: Scalar, position: number): Result<Scalar, TuffError> {
  if (isReference(current) || typeof current === "boolean" || typeof value === "boolean") return { ok: true, value };
  return convertTo(value, current.type, position);
}

/**
 * Runs one statement in the innermost block.
 * @param statement The statement to run.
 * @param env The blocks being evaluated, outermost first.
 * @param scope The innermost block, which receives declared names.
 * @param run The loop budget shared by the run.
 * @returns Ok when the statement ran, or Err describing the failure.
 */
function execute(statement: Statement, env: Env, scope: Scope, run: RunState): Result<null, TuffError> {
  if (statement.kind === "block") return executeBlock(statement, env, run, steps);
  if (statement.kind === "if") return executeIf(statement, env, run, steps);
  if (statement.kind === "while") return executeWhile(statement, env, run, steps);

  if (statement.kind === "let") {
    if (statement.value.kind === "ref") {
      const target = lookup(env, statement.value.name);
      if (target === undefined) return missingName(statement.value.position, statement.value.name);
      scope.set(statement.name, { value: { target, mutable: statement.value.mutable } });
      return { ok: true, value: null };
    }
    const value = evaluateExpr(statement.value, env, run);
    if (!value.ok) return value;
    const declared = annotatedValue(statement, value.value);
    if (!declared.ok) return declared;
    scope.set(statement.name, { value: declared.value });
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
export function evaluateBody(body: Body, env: Env, run: RunState): Result<Scalar, TuffError> {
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
  const result = evaluateBody(body, [], { iterations: 0 });
  if (!result.ok) return result;
  const exitCode = typeof result.value === "boolean" ? (result.value ? 1 : 0) : result.value.value;
  return { ok: true, value: exitCode };
}

const steps: Steps = { expr: evaluateExpr, statement: execute };

