import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { BlockStatement, Body, Expr, IfStatement, LetStatement, Statement, WhileStatement } from "../ast/ast.ts";
import { checkAssign, checkAssignThrough, referenceTarget } from "./assignment.ts";
import { alreadyDeclared } from "./collection/errors.ts";
import { checkAssignPlace } from "./collection/place";
import { checkStructDeclaration } from "./collection/struct";
import { checkCall, declaredType } from "./collection/value";
import { checkFunctionDeclaration } from "./function";
import { annotatedReference } from "./errors.ts";
import { kindOf, withScope, type CheckExpr, type Scopes, type StaticScope, type ValueType } from "./scope.ts";

/**
 * Checks the condition of an `if` or `while`: it must be a boolean.
 * @param condition The condition expression.
 * @param keyword The keyword that owns the condition.
 * @param position Zero-based source index of the keyword.
 * @param scopes The enclosing blocks.
 * @param check Checks the condition.
 * @returns Ok if the condition is a boolean, or Err describing the failure.
 */
export function checkCondition(
  condition: Expr,
  keyword: "if" | "while",
  position: number,
  scopes: Scopes,
  check: CheckExpr,
): Result<null, TuffError> {
  const found = check(condition, scopes);
  if (!found.ok) return found;

  if (found.value !== "boolean") {
    return invalidSource(position, {
      message: `The condition of "${keyword}" must be a boolean, but it is a ${kindOf(found.value)}.`,
      context: `the "${keyword}" at position ${position}`,
      why: "A condition chooses a path only by a boolean, and a number does not convert to one.",
      fix: `Compare the number to get a boolean, such as ${keyword} (x != 0).`,
    });
  }
  return { ok: true, value: null };
}

/**
 * Checks a let declaration: its name must be new in the block, and its value must check.
 * @param statement The let statement.
 * @param scope The block that receives the name.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the declared value.
 * @returns Ok after binding the name, or Err describing the failure.
 */
function checkLet(statement: LetStatement, scope: StaticScope, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  if (scope.has(statement.name)) return alreadyDeclared(statement.name, statement.namePosition);

  if (statement.value.kind === "call") {
    const called = checkCall(statement.value, scopes, check);
    if (!called.ok) return called;
    const { reference, target } = called.value;

    if (reference !== undefined && target !== undefined) {
      if (statement.annotation !== undefined) return annotatedReference(statement.name, statement.annotation.position);
      scope.set(statement.name, { kind: "reference", mutable: statement.mutable, refMutable: reference === "mutable", target });
      return { ok: true, value: null };
    }
  }

  if (statement.value.kind === "ref") {
    if (statement.annotation !== undefined) return annotatedReference(statement.name, statement.annotation.position);
    const target = referenceTarget(statement.value, scopes);
    if (!target.ok) return target;
    scope.set(statement.name, {
      kind: "reference",
      mutable: statement.mutable,
      refMutable: statement.value.mutable,
      target: target.value,
    });
    return { ok: true, value: null };
  }

  const type = declaredType(statement, statement.value, scopes, check);
  if (!type.ok) return type;
  scope.set(statement.name, { kind: "scalar", mutable: statement.mutable, type: type.value });
  return { ok: true, value: null };
}

/**
 * Checks a block statement: its statements run in their own scope.
 * @param statement The block statement.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the expressions inside it.
 * @returns Ok if every statement is valid, or Err describing the first failure.
 */
function checkBlockStatement(statement: BlockStatement, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  return withScope(scopes, (scope) => {
    for (const inner of statement.statements) {
      const done = checkStatement(inner, scope, scopes, check);
      if (!done.ok) return done;
    }
    return { ok: true, value: null };
  });
}

/**
 * Checks an if statement: a boolean condition, and two statement blocks.
 * @param statement The if statement.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the expressions inside it.
 * @returns Ok if the statement is valid, or Err describing the failure.
 */
function checkIfStatement(statement: IfStatement, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const test = checkCondition(statement.condition, "if", statement.position, scopes, check);
  if (!test.ok) return test;
  const then = checkBlockStatement(statement.then, scopes, check);
  if (!then.ok) return then;
  return checkBlockStatement(statement.otherwise, scopes, check);
}

/**
 * Checks a while statement: a boolean condition, and a statement block.
 * @param statement The while statement.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the expressions inside it.
 * @returns Ok if the statement is valid, or Err describing the failure.
 */
function checkWhileStatement(statement: WhileStatement, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const test = checkCondition(statement.condition, "while", statement.position, scopes, check);
  if (!test.ok) return test;
  return checkBlockStatement(statement.body, scopes, check);
}

/**
 * Checks one statement and binds any name it declares in the block's scope.
 * @param statement The statement.
 * @param scope The innermost block, which receives declared names.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the expressions inside the statement.
 * @returns Ok if the statement is valid, or Err describing the failure.
 */
function checkStatement(statement: Statement, scope: StaticScope, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  switch (statement.kind) {
    case "let":
      return checkLet(statement, scope, scopes, check);
    case "assign":
      return checkAssign(statement, scopes, check);
    case "assignThrough":
      return checkAssignThrough(statement, scopes, check);
    case "assignPlace":
      return checkAssignPlace(statement, scopes, check);
    case "struct":
      return checkStructDeclaration(statement, scope, scopes);
    case "fn":
      return checkFunctionDeclaration(statement, scope, scopes, check);
    case "block":
      return checkBlockStatement(statement, scopes, check);
    case "if":
      return checkIfStatement(statement, scopes, check);
    case "while":
      return checkWhileStatement(statement, scopes, check);
  }
}

/**
 * Checks a body: its statements in order, then its final expression, which gives the body its type.
 * @param body The body.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks expressions, including the final expression.
 * @returns Ok with the body's type, or Err describing the first failure in source order.
 */
export function checkBody(body: Body, scopes: Scopes, check: CheckExpr): Result<ValueType, TuffError> {
  return withScope(scopes, (scope) => {
    for (const statement of body.statements) {
      const done = checkStatement(statement, scope, scopes, check);
      if (!done.ok) return done;
    }
    return check(body.result, scopes);
  });
}
