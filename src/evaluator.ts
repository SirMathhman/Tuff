import type { Expression, Program } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Result } from "./result.ts";

/**
 * A single variable binding.
 *
 * @purpose Carries a variable's current value together with whether it may be reassigned.
 */
interface Binding {
  value: number;
  mutable: boolean;
}

/**
 * The variable environment during evaluation.
 *
 * @purpose Maps declared variable names to their bindings so references and assignments can be resolved.
 */
export type Env = Map<string, Binding>;

/**
 * Evaluates a parsed program: statements followed by an optional trailing expression.
 *
 * @param program - The program to evaluate.
 * @param env - The variable environment inherited from the enclosing scope.
 * @returns The program's value on success, or an eval diagnostic.
 * @purpose Executes each statement in order, then evaluates the trailing expression (or the last statement's value).
 */
export function evaluateProgram(
  program: Program,
  env: Env,
): Result<number, TuffError> {
  let lastValue: Result<number, TuffError> | null = null;
  for (const statement of program.statements) {
    if (statement.kind === "let") {
      const value = evaluate(statement.initializer, env);
      if (!value.ok) {
        return value;
      }
      env.set(statement.name, { value: value.value, mutable: statement.mutable });
      lastValue = value;
    } else {
      const assigned = evaluate(statement.value, env);
      if (!assigned.ok) {
        return assigned;
      }
      const binding = env.get(statement.target.name);
      if (binding === undefined) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: `undefined variable '${statement.target.name}'`,
            position: statement.position,
            hint: "declare it with 'let name = value' before using it",
          },
        };
      }
      if (!binding.mutable) {
        return {
          ok: false,
          error: {
            kind: "eval",
            message: `variable '${statement.target.name}' is not mutable`,
            position: statement.position,
            hint: "declare it with 'let mut name = value' to allow reassignment",
          },
        };
      }
      binding.value = assigned.value;
      lastValue = assigned;
    }
  }
  if (program.tail !== null) {
    return evaluate(program.tail, env);
  }
  if (lastValue !== null) {
    return lastValue;
  }
  return {
    ok: false,
    error: {
      kind: "eval",
      message: "empty program has no value",
      position: 0,
      hint: "add an expression after the statements",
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
    return { ok: true, value: bound.value };
  }
  if (expr.kind === "assign") {
    const value = evaluate(expr.value, env);
    if (!value.ok) {
      return value;
    }
    const binding = env.get(expr.target.name);
    if (binding === undefined) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `undefined variable '${expr.target.name}'`,
          position: expr.position,
          hint: "declare it with 'let name = value' before using it",
        },
      };
    }
    if (!binding.mutable) {
      return {
        ok: false,
        error: {
          kind: "eval",
          message: `variable '${expr.target.name}' is not mutable`,
          position: expr.position,
          hint: "declare it with 'let mut name = value' to allow reassignment",
        },
      };
    }
    binding.value = value.value;
    return value;
  }
  if (expr.kind === "block") {
    return evaluateProgram(
      { statements: expr.statements, tail: expr.tail },
      env,
    );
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
