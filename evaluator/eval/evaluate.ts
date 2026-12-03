import { type Result } from "../../core/result";
import { invalidSource, type TuffError } from "../../core/tuff-error";
import type { Body, ChainExpr, Expr, Scalar, Statement } from "../ast/ast.ts";
import { type Env, isReference, lookup, type Scope } from "./env.ts";
import { applyLink, booleanOf, compareScalars } from "./operators.ts";

/**
 * Reports a name that the parser should have rejected. Reaching this means the AST was built wrongly.
 * @param position Zero-based source index of the name.
 * @param name The name that could not be found.
 * @returns A failed Result describing the missing name.
 */
function missingName(position: number, name: string): Result<never, TuffError> {
  return invalidSource(
    position,
    `Name "${name}" has no binding when the expression is evaluated, so the parser did not check it.`,
    `Declare "${name}" with let in this block or an enclosing one before using it.`,
  );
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
    return invalidSource(
      position,
      `Name "${name}" does not hold a reference, so "*" has nothing to read.`,
      `Remove the "*", or bind a reference to it with let r = &${name};.`,
    );
  }
  const target = binding.value.target.value;

  if (isReference(target)) {
    return invalidSource(
      position,
      `Name "${name}" refers to a reference, and only a value can be read here.`,
      "Point the reference at a binding that holds a value.",
    );
  }
  return { ok: true, value: target };
}

/**
 * Evaluates a chain of operands joined by operators of one level, left to right.
 * @param expr The chain: a first operand and the links that follow it.
 * @param env The blocks being evaluated.
 * @returns Ok with the folded value, or Err describing the failure.
 */
function chainValue(expr: ChainExpr, env: Env): Result<Scalar, TuffError> {
  const first = evaluateExpr(expr.first, env);
  if (!first.ok) return first;
  let value = first.value;

  for (const link of expr.links) {
    const right = evaluateExpr(link.operand, env);
    if (!right.ok) return right;
    const next = applyLink(value, right.value, link);
    if (!next.ok) return next;
    value = next.value;
  }
  return { ok: true, value };
}

/**
 * Evaluates one expression. A conditional evaluates only the branch that its condition selects.
 * @param expr The expression to evaluate.
 * @param env The blocks being evaluated, outermost first.
 * @returns Ok with the value, or Err describing the failure.
 */
export function evaluateExpr(expr: Expr, env: Env): Result<Scalar, TuffError> {
  switch (expr.kind) {
    case "literal":
      return { ok: true, value: expr.value };

    case "name": {
      const binding = lookup(env, expr.name);
      if (binding === undefined) return missingName(expr.position, expr.name);

      if (isReference(binding.value)) {
        return invalidSource(
          expr.position,
          `Name "${expr.name}" holds a reference, and a reference cannot be used as a value.`,
          `Read the value it points to with *${expr.name}.`,
        );
      }
      return { ok: true, value: binding.value };
    }
    case "deref":
      return dereferenceValue(expr.name, expr.position, env);

    case "not": {
      const inner = evaluateExpr(expr.operand, env);
      if (!inner.ok) return inner;
      const boolean = booleanOf(inner.value, expr.position, "!");
      if (!boolean.ok) return boolean;
      return { ok: true, value: !boolean.value };
    }
    case "chain":
      return chainValue(expr, env);

    case "compare": {
      const left = evaluateExpr(expr.left, env);
      if (!left.ok) return left;
      const right = evaluateExpr(expr.right, env);
      if (!right.ok) return right;
      return compareScalars(left.value, right.value, expr.op, expr.position);
    }
    case "block":
      return evaluateBody(expr.body, env);

    case "if": {
      const condition = evaluateExpr(expr.condition, env);
      if (!condition.ok) return condition;
      const selected = booleanOf(condition.value, expr.position, "if");
      if (!selected.ok) return selected;
      return evaluateExpr(selected.value ? expr.then : expr.otherwise, env);
    }
  }
}

/**
 * Runs one statement in the innermost block.
 * @param statement The statement to run.
 * @param env The blocks being evaluated, outermost first.
 * @param scope The innermost block, which receives declared names.
 * @returns Ok when the statement ran, or Err describing the failure.
 */
function execute(statement: Statement, env: Env, scope: Scope): Result<null, TuffError> {
  if (statement.kind === "let") {
    if (statement.value.kind === "ref") {
      const target = lookup(env, statement.value.name);
      if (target === undefined) return missingName(statement.value.position, statement.value.name);
      scope.set(statement.name, { value: { target, mutable: statement.value.mutable } });
      return { ok: true, value: null };
    }
    const value = evaluateExpr(statement.value, env);
    if (!value.ok) return value;
    scope.set(statement.name, { value: value.value });
    return { ok: true, value: null };
  }

  const value = evaluateExpr(statement.value, env);
  if (!value.ok) return value;
  const binding = lookup(env, statement.name);
  if (binding === undefined) return missingName(statement.position, statement.name);

  if (statement.kind === "assign") {
    binding.value = value.value;
    return { ok: true, value: null };
  }

  if (!isReference(binding.value)) {
    return invalidSource(
      statement.position,
      `Name "${statement.name}" does not hold a reference, so "*" has nothing to assign through.`,
      `Assign to "${statement.name}" directly, or bind a reference with let r = &mut ${statement.name};.`,
    );
  }
  binding.value.target.value = value.value;
  return { ok: true, value: null };
}

/**
 * Evaluates a body: its statements in order, then its final expression, in a new block.
 * @param body The statements and final expression.
 * @param env The enclosing blocks, outermost first.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
export function evaluateBody(body: Body, env: Env): Result<Scalar, TuffError> {
  const scope: Scope = new Map();
  env.push(scope);

  for (const statement of body.statements) {
    const done = execute(statement, env, scope);
    if (!done.ok) return done;
  }

  const result = evaluateExpr(body.result, env);
  env.pop();
  return result;
}

/**
 * Evaluates a whole program. A boolean result is an exit code of 1 for true and 0 for false.
 * @param body The parsed program.
 * @returns Ok with the exit code, or Err describing the failure.
 */
export function evaluateProgram(body: Body): Result<number, TuffError> {
  const result = evaluateBody(body, []);
  if (!result.ok) return result;
  const exitCode = typeof result.value === "boolean" ? (result.value ? 1 : 0) : result.value;
  return { ok: true, value: exitCode };
}
