import type { Expression, IfExpression, Program, Statement } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";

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
    const outcome = evaluateStatement(statement, env);
    if (!outcome.ok) {
      return outcome;
    }
    // A statement that produces no value (an else-less if-statement with a
    // false condition, or a while loop) must not overwrite the previous
    // statement's value.
    if (outcome.value !== undefined) {
      lastValue = { ok: true, value: outcome.value };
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
 * Evaluates a single statement, updating the environment as needed.
 *
 * @param statement - The statement to evaluate.
 * @param env - The variable environment used to resolve references and assignments.
 * @returns The statement's value, `undefined` when the statement produces none (a while loop, or an else-less if-statement whose condition is false), or an eval diagnostic.
 * @purpose Single rule shared by the program body and a while loop's body so both read identically.
 */
function evaluateStatement(
  statement: Statement,
  env: Env,
): Result<number | undefined, TuffError> {
  if (statement.kind === "let") {
    const value = evaluate(statement.initializer, env);
    if (!value.ok) {
      return value;
    }
    env.set(statement.name, {
      value: value.value,
      mutable: statement.mutable,
    });
    return { ok: true, value: value.value };
  }
  if (statement.kind === "block") {
    const body = evaluateProgram(
      { statements: statement.statements, tail: statement.tail },
      env,
    );
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: body.value };
  }
  if (statement.kind === "if") {
    return evaluateIf(statement, env);
  }
  if (statement.kind === "while") {
    for (;;) {
      const condition = evaluate(statement.condition, env);
      if (!condition.ok) {
        return condition;
      }
      if (condition.value !== 1) {
        break;
      }
      const body = evaluateStatement(statement.body, env);
      if (!body.ok) {
        return body;
      }
    }
    // A loop yields no value of its own.
    return { ok: true, value: undefined };
  }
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
  return { ok: true, value: assigned.value };
}

/**
 * Evaluates a parsed Tuff expression to a number.
 *
 * @param expr - The expression to evaluate.
 * @param env - The variable environment used to resolve references.
 * @returns The numeric value on success, or an eval diagnostic for division by zero or an undefined variable.
 * @purpose Walks the AST and computes the value of an expression; type rules are enforced statically by the validation stage.
 */
function evaluate(expr: Expression, env: Env): Result<number, TuffError> {
  if (expr.kind === "int") {
    return { ok: true, value: expr.value };
  }
  if (expr.kind === "bool") {
    return { ok: true, value: expr.value ? 1 : 0 };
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
    if (expr.op === "!") {
      return { ok: true, value: operand.value === 1 ? 0 : 1 };
    }
    return { ok: true, value: -operand.value };
  }
  if (expr.kind === "type_check") {
    // The check was resolved during validation, where types are known; here
    // we only evaluate the operand so its own errors still surface, then
    // report the precomputed answer.
    const operand = evaluate(expr.operand, env);
    if (!operand.ok) {
      return operand;
    }
    return { ok: true, value: expr.resolved ? 1 : 0 };
  }
  if (expr.kind === "comparison") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    const right = evaluate(expr.right, env);
    if (!right.ok) {
      return right;
    }
    switch (expr.op) {
      case "<":
        return { ok: true, value: left.value < right.value ? 1 : 0 };
      case "<=":
        return { ok: true, value: left.value <= right.value ? 1 : 0 };
      case ">":
        return { ok: true, value: left.value > right.value ? 1 : 0 };
      case ">=":
        return { ok: true, value: left.value >= right.value ? 1 : 0 };
      case "==":
        return { ok: true, value: left.value === right.value ? 1 : 0 };
      case "!=":
        return { ok: true, value: left.value !== right.value ? 1 : 0 };
    }
  }
  if (expr.kind === "logical_or") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    if (left.value === 1) {
      return { ok: true, value: 1 };
    }
    return evaluate(expr.right, env);
  }
  if (expr.kind === "if") {
    const outcome = evaluateIf(expr, env);
    if (!outcome.ok) {
      return outcome;
    }
    if (outcome.value === undefined) {
      // Unreachable: validation rejects else-less if-expressions before
      // evaluation, so only if-statements reach here with a missing else.
      return {
        ok: false,
        error: {
          kind: "eval",
          message: "if-expression has no else branch",
          position: expr.position,
          hint: "add an 'else' branch: 'if (condition) then else other'",
        },
      };
    }
    return { ok: true, value: outcome.value };
  }
  if (expr.kind === "logical_and") {
    const left = evaluate(expr.left, env);
    if (!left.ok) {
      return left;
    }
    if (left.value !== 1) {
      return { ok: true, value: 0 };
    }
    return evaluate(expr.right, env);
  }
  if (expr.kind === "match") {
    const subject = evaluate(expr.subject, env);
    if (!subject.ok) {
      return subject;
    }
    for (const matchCase of expr.cases) {
      const pattern = matchCase.pattern;
      const matches =
        pattern.kind === "wildcard"
          ? true
          : pattern.kind === "int"
            ? subject.value === pattern.value
            : subject.value === (pattern.value ? 1 : 0);
      if (matches) {
        return evaluate(matchCase.body, env);
      }
    }
    // Unreachable: validation rejects non-exhaustive matches before
    // evaluation, so some arm always matches.
    return {
      ok: false,
      error: {
        kind: "eval",
        message: "no match case matched",
        position: expr.position,
        hint: "add a '_' case to cover every value",
      },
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

/**
 * Evaluates an if node to a value, or to no value at all.
 *
 * @param expr - The if node to evaluate.
 * @param env - The variable environment used to resolve references.
 * @returns The chosen branch's value, `undefined` when no branch ran (an else-less if-statement with a false condition), or an eval diagnostic.
 * @purpose Single rule for both if forms so the "no branch ran" outcome is expressible; only used inside the evaluator.
 */
function evaluateIf(
  expr: IfExpression,
  env: Env,
): Result<number | undefined, TuffError> {
  const condition = evaluate(expr.condition, env);
  if (!condition.ok) {
    return condition;
  }
  if (condition.value === 1) {
    const thenBranch = evaluate(expr.thenBranch, env);
    if (!thenBranch.ok) {
      return thenBranch;
    }
    return { ok: true, value: thenBranch.value };
  }
  if (expr.elseBranch === null) {
    return { ok: true, value: undefined };
  }
  const elseBranch = evaluate(expr.elseBranch, env);
  if (!elseBranch.ok) {
    return elseBranch;
  }
  return { ok: true, value: elseBranch.value };
}
