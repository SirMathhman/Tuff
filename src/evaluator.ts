import type { Expression, Program } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Result } from "./result.ts";

/**
 * The variable environment during evaluation.
 *
 * @purpose Maps declared variable names to their values so references can be resolved.
 */
export type Env = Map<string, number>;

/**
 * Evaluates a parsed program: let statements followed by an optional trailing expression.
 *
 * @param program - The program to evaluate.
 * @param env - The variable environment inherited from the enclosing scope.
 * @returns The program's value on success, or an eval diagnostic.
 * @purpose Binds each let in order, then evaluates the trailing expression (or the last binding).
 */
export function evaluateProgram(
  program: Program,
  env: Env,
): Result<number, TuffError> {
  let lastBound: Result<number, TuffError> | null = null;
  for (const statement of program.lets) {
    const value = evaluate(statement.initializer, env);
    if (!value.ok) {
      return value;
    }
    env.set(statement.name, value.value);
    lastBound = value;
  }
  if (program.tail !== null) {
    return evaluate(program.tail, env);
  }
  if (lastBound !== null) {
    return lastBound;
  }
  return {
    ok: false,
    error: {
      kind: "eval",
      message: "empty program has no value",
      position: 0,
      hint: "add an expression after the let statements",
    },
  };
}

/**
 * Evaluates a parsed Tuff expression to a number.
 *
 * @param expr - The expression to evaluate.
 * @param env - The variable environment used to resolve references.
 * @returns The numeric value on success, or an eval diagnostic for division by zero or an undefined variable.
 * @purpose Walks the AST and computes the value of an arithmetic expression.
 */
function evaluate(expr: Expression, env: Env): Result<number, TuffError> {
  if (expr.kind === "int") {
    return { ok: true, value: expr.value };
  }
  if (expr.kind === "var") {
    const bound = env.get(expr.name);
    if (bound === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `undefined variable '${expr.name}'`,
          position: expr.position,
          hint: "declare it with 'let name = value' before using it",
        },
      };
    }
    return { ok: true, value: bound };
  }
  if (expr.kind === "block") {
    return evaluateProgram({ lets: expr.lets, tail: expr.tail }, env);
  }
  if (expr.kind === "unary") {
    const operand = evaluate(expr.operand, env);
    if (!operand.ok) {
      return operand;
    }
    return { ok: true, value: -operand.value };
  }
  const left = evaluate(expr.left, env);
  if (!left.ok) {
    return left;
  }
  const right = evaluate(expr.right, env);
  if (!right.ok) {
    return right;
  }
  switch (expr.op) {
    case "+":
      return { ok: true, value: left.value + right.value };
    case "-":
      return { ok: true, value: left.value - right.value };
    case "*":
      return { ok: true, value: left.value * right.value };
    case "/":
      if (right.value === 0) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: "division by zero",
            position: expr.position,
            hint: "replace the divisor with a non-zero value",
          },
        };
      }
      return { ok: true, value: Math.trunc(left.value / right.value) };
  }
}
