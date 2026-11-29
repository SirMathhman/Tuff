import type { Expression, Program } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Result } from "./result.ts";

/**
 * The binding table during validation.
 *
 * @purpose Maps variable names to their mutability so references and assignment targets can be checked without executing anything.
 */
type BindingTable = Map<string, boolean>;

/**
 * Validates a parsed program: every variable reference and assignment target must be declared beforehand and mutable when assigned.
 *
 * @param program - The program to validate.
 * @returns The same program on success, or a validate diagnostic at the first unresolved or non-mutable name.
 * @purpose Catches name-related errors statically, before evaluation executes any arithmetic.
 */
export function validate(program: Program): Result<Program, TuffError> {
  const result = validateProgram(program, new Map());
  if (!result.ok) {
    return result;
  }
  return { ok: true, value: program };
}

/**
 * Validates each statement in order, then the trailing expression.
 *
 * @param program - The program body to validate.
 * @param bindings - The bindings visible at the start of the body.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Mirrors the evaluator's execution order so validation sees exactly the names evaluation would see.
 */
function validateProgram(
  program: Program,
  bindings: BindingTable,
): Result<unknown, TuffError> {
  for (const statement of program.statements) {
    if (statement.kind === "let") {
      const initializer = validateExpression(statement.initializer, bindings);
      if (!initializer.ok) {
        return initializer;
      }
      bindings.set(statement.name, statement.mutable);
    } else {
      const value = validateExpression(statement.value, bindings);
      if (!value.ok) {
        return value;
      }
      const check = checkAssignmentTarget(statement.target.name, statement.position, bindings);
      if (!check.ok) {
        return check;
      }
    }
  }
  if (program.tail !== null) {
    return validateExpression(program.tail, bindings);
  }
  return { ok: true, value: undefined };
}

/**
 * Validates an expression, resolving every name it contains.
 *
 * @param expr - The expression to validate.
 * @param bindings - The bindings visible at this point.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Walks the AST without computing values, checking references and assignment targets.
 */
function validateExpression(
  expr: Expression,
  bindings: BindingTable,
): Result<unknown, TuffError> {
  if (expr.kind === "int" || expr.kind === "bool") {
    return { ok: true, value: undefined };
  }
  if (expr.kind === "var") {
    if (!bindings.has(expr.name)) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `undefined variable '${expr.name}'`,
          position: expr.position,
          hint: "declare it with 'let name = value' before using it",
        },
      };
    }
    return { ok: true, value: undefined };
  }
  if (expr.kind === "assign") {
    const value = validateExpression(expr.value, bindings);
    if (!value.ok) {
      return value;
    }
    return checkAssignmentTarget(expr.target.name, expr.position, bindings);
  }
  if (expr.kind === "block") {
    return validateProgram({ statements: expr.statements, tail: expr.tail }, bindings);
  }
  if (expr.kind === "unary") {
    return validateExpression(expr.operand, bindings);
  }
  if (expr.kind === "logical_or") {
    const left = validateExpression(expr.left, bindings);
    if (!left.ok) {
      return left;
    }
    return validateExpression(expr.right, bindings);
  }
  const left = validateExpression(expr.left, bindings);
  if (!left.ok) {
    return left;
  }
  return validateExpression(expr.right, bindings);
}

/**
 * Checks that an assignment target is declared and mutable.
 *
 * @param name - The variable being assigned.
 * @param position - The source position of the assignment.
 * @param bindings - The bindings visible at this point.
 * @returns Ok when the target is assignable, or a validate diagnostic.
 * @purpose Centralizes the defined-and-mutable rule so validation and future checks share one implementation.
 */
function checkAssignmentTarget(
  name: string,
  position: number,
  bindings: BindingTable,
): Result<unknown, TuffError> {
  if (!bindings.has(name)) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `undefined variable '${name}'`,
        position,
        hint: "declare it with 'let name = value' before using it",
      },
    };
  }
  if (!bindings.get(name)) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `variable '${name}' is not mutable`,
        position,
        hint: "declare it with 'let mut name = value' to allow reassignment",
      },
    };
  }
  return { ok: true, value: undefined };
}
