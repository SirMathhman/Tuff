import { type Result } from "../../core/result.ts";
import { divisionByZero, type TuffError } from "../../core/tuff-error.ts";
import type { Body, Expr, Link, Statement } from "../ast/ast.ts";

/** The result of a check that found nothing wrong. */
const OK: Result<null, TuffError> = { ok: true, value: null };

/**
 * Checks each link of a chain: a division by a literal zero is an error, and so is any error inside an operand.
 * @param links The operators and operands that follow the first operand.
 * @returns Ok if no link divides by a literal zero, or Err at the first such division.
 */
function checkLinks(links: Link[]): Result<null, TuffError> {
  for (const link of links) {
    if (link.op === "/" && link.operand.kind === "literal" && link.operand.value === 0) {
      return divisionByZero(link.position);
    }
    const checked = checkExpr(link.operand);
    if (!checked.ok) return checked;
  }
  return OK;
}

/**
 * Checks an expression and everything nested inside it, on every path, whether or not it runs.
 * @param expr The expression to check.
 * @returns Ok if it has no division by a literal zero, or Err at the first such division.
 */
function checkExpr(expr: Expr): Result<null, TuffError> {
  switch (expr.kind) {
    case "literal":
    case "name":
    case "deref":
      return OK;

    case "not":
      return checkExpr(expr.operand);

    case "chain": {
      const first = checkExpr(expr.first);
      if (!first.ok) return first;
      return checkLinks(expr.links);
    }

    case "compare": {
      const left = checkExpr(expr.left);
      if (!left.ok) return left;
      return checkExpr(expr.right);
    }
    case "block":
      return checkBody(expr.body);

    case "if": {
      const test = checkExpr(expr.condition);
      if (!test.ok) return test;
      const then = checkExpr(expr.then);
      if (!then.ok) return then;
      return checkExpr(expr.otherwise);
    }
  }
}

/**
 * Checks one statement and everything nested inside it.
 * @param statement The statement to check.
 * @returns Ok if it has no division by a literal zero, or Err at the first such division.
 */
function checkStatement(statement: Statement): Result<null, TuffError> {
  switch (statement.kind) {
    case "let":
      return statement.value.kind === "ref" ? OK : checkExpr(statement.value);

    case "assign":
    case "assignThrough":
      return checkExpr(statement.value);

    case "block":
      return checkStatements(statement.statements);

    case "if": {
      const test = checkExpr(statement.condition);
      if (!test.ok) return test;
      const then = checkStatement(statement.then);
      if (!then.ok) return then;
      return checkStatement(statement.otherwise);
    }

    case "while": {
      const test = checkExpr(statement.condition);
      if (!test.ok) return test;
      return checkStatement(statement.body);
    }
  }
}

/**
 * Checks a list of statements in order.
 * @param statements The statements to check.
 * @returns Ok if none divides by a literal zero, or Err at the first such division.
 */
function checkStatements(statements: Statement[]): Result<null, TuffError> {
  for (const statement of statements) {
    const checked = checkStatement(statement);
    if (!checked.ok) return checked;
  }
  return OK;
}

/**
 * Checks a body: its statements, then its final expression.
 * @param body The body to check.
 * @returns Ok if none divides by a literal zero, or Err at the first such division.
 */
function checkBody(body: Body): Result<null, TuffError> {
  const statements = checkStatements(body.statements);
  if (!statements.ok) return statements;
  return checkExpr(body.result);
}

/**
 * Validates a parsed program before it runs. A division by a literal zero is rejected even when its code is never run,
 * because the check does not depend on evaluation. Other errors, such as a divisor that is zero only at run time, stay lazy.
 * @param body The parsed program.
 * @returns Ok if the program is valid, or Err describing the first literal division by zero.
 */
export function validateDivisors(body: Body): Result<null, TuffError> {
  return checkBody(body);
}
