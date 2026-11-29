import type { Expression, Program } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { ErrResult, Result } from "./result.ts";

/**
 * The primitive value types Tuff distinguishes at runtime.
 *
 * @purpose Lets the evaluator keep booleans apart from integers so arithmetic rejects them.
 */
type ValueType = "int" | "bool";

/**
 * A typed value produced by evaluating an expression.
 *
 * @purpose Pairs a numeric value with its type so type rules can be enforced during evaluation.
 */
interface Value {
  value: number;
  type: ValueType;
}

/**
 * A single variable binding.
 *
 * @purpose Carries a variable's current value, its type, and whether it may be reassigned.
 */
interface Binding {
  value: number;
  type: ValueType;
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
 * @returns The program's typed value on success, or an eval diagnostic.
 * @purpose Executes each statement in order, then evaluates the trailing expression (or the last statement's value).
 */
export function evaluateProgram(
  program: Program,
  env: Env,
): Result<Value, TuffError> {
  let lastValue: Result<Value, TuffError> | null = null;
  for (const statement of program.statements) {
    if (statement.kind === "let") {
      const value = evaluate(statement.initializer, env);
      if (!value.ok) {
        return value;
      }
      env.set(statement.name, {
        value: value.value.value,
        type: value.value.type,
        mutable: statement.mutable,
      });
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
      if (assigned.value.type !== binding.type) {
        return typeMismatch(
          assigned.value.type,
          binding.type,
          statement.position,
        );
      }
      binding.value = assigned.value.value;
      lastValue = assigned;
    }
  }
  const finalValue =
    program.tail !== null ? evaluate(program.tail, env) : lastValue;
  if (finalValue !== null) {
    return finalValue;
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
 * @returns The typed value on success, or an eval diagnostic for division by zero, an undefined variable, or a type mismatch.
 * @purpose Walks the AST and computes the value of an expression, enforcing that booleans never enter arithmetic.
 */
function evaluate(expr: Expression, env: Env): Result<Value, TuffError> {
  if (expr.kind === "int") {
    return { ok: true, value: { value: expr.value, type: "int" } };
  }
  if (expr.kind === "bool") {
    return {
      ok: true,
      value: { value: expr.value ? 1 : 0, type: "bool" },
    };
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
    return {
      ok: true,
      value: { value: bound.value, type: bound.type },
    };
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
    if (value.value.type !== binding.type) {
      return typeMismatch(value.value.type, binding.type, expr.position);
    }
    binding.value = value.value.value;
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
    if (operand.value.type !== "int") {
      return typeMismatch(operand.value.type, "int", expr.position);
    }
    return { ok: true, value: { value: -operand.value.value, type: "int" } };
  }
  if (expr.kind === "logical_or") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    if (left.value.type !== "bool") {
      return typeMismatch(left.value.type, "bool", expr.position);
    }
    if (left.value.value === 1) {
      return { ok: true, value: { value: 1, type: "bool" } };
    }
    const right = evaluate(expr.right, env);
    if (!right.ok) {
      return right;
    }
    if (right.value.type !== "bool") {
      return typeMismatch(right.value.type, "bool", expr.position);
    }
    return {
      ok: true,
      value: { value: right.value.value, type: "bool" },
    };
  }
  const left = evaluate(expr.left, env);
  if (!left.ok) {
    return left;
  }
  const right = evaluate(expr.right, env);
  if (!right.ok) {
    return right;
  }
  if (left.value.type !== "int" || right.value.type !== "int") {
    return typeMismatch(
      left.value.type !== "int" ? left.value.type : right.value.type,
      "int",
      expr.position,
    );
  }
  switch (expr.op) {
    case "+":
      return {
        ok: true,
        value: { value: left.value.value + right.value.value, type: "int" },
      };
    case "-":
      return {
        ok: true,
        value: { value: left.value.value - right.value.value, type: "int" },
      };
    case "*":
      return {
        ok: true,
        value: { value: left.value.value * right.value.value, type: "int" },
      };
    case "/":
      if (right.value.value === 0) {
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
      return {
        ok: true,
        value: {
          value: Math.trunc(left.value.value / right.value.value),
          type: "int",
        },
      };
  }
}

/**
 * Builds a type-mismatch diagnostic for a value used where another type is required.
 *
 * @param actual - The type of the offending value.
 * @param expected - The type the context requires.
 * @param position - The source position of the offending expression.
 * @returns An eval diagnostic naming both types.
 * @purpose Centralizes the one remaining dynamic type rule so every mismatch reads the same way.
 */
function typeMismatch(
  actual: ValueType,
  expected: ValueType,
  position: number,
): ErrResult<TuffError> {
  return {
    ok: false,
    error: {
      kind: "eval",
      message: `type mismatch: got ${actual}, expected ${expected}`,
      position,
      hint:
        expected === "bool"
          ? "only booleans may be combined with '||' or assigned to boolean variables"
          : "booleans cannot be used in arithmetic or assigned to integer variables",
    },
  };
}
