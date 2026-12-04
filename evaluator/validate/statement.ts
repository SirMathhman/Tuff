import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { BlockStatement, Body, Expr, IfStatement, LetStatement, Statement, WhileStatement } from "../ast/ast.ts";
import { checkAssign, checkAssignThrough, referenceTarget } from "./base/assignment";
import { alreadyDeclared } from "./base/collection-errors";
import { checkCondition } from "./base/condition";
import { annotatedReference } from "./base/errors";
import { withScope, type CheckExpr, type Scopes, type StaticScope } from "./base/scope";
import { type Type, type ValueType } from "./types/type-model";
import { checkAssignPlace } from "./collection/place";
import { checkEnumDeclaration } from "./collection/enum";
import { checkStructDeclaration } from "./collection/struct";
import { checkCall, checkValue, declaredType, fitValue } from "./collection/value";
import { checkFunctionDeclaration } from "./function/declaration";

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
      return checkAssign(statement, scopes, check, (expr, inner) => checkTyped(expr, inner, check));
    case "assignThrough":
      return checkAssignThrough(statement, scopes, check);
    case "assignPlace":
      return checkAssignPlace(statement, scopes, check, (expr, inner) => checkTyped(expr, inner, check));
    case "struct":
      return checkStructDeclaration(statement, scope, scopes);
    case "enum":
      return checkEnumDeclaration(statement, scope);
    case "typeAlias":
      return { ok: true, value: null };

    case "fn": {
      const declared = checkFunctionDeclaration(statement, scope, scopes, check, (expr, inner) => checkTyped(expr, inner, check), fitValue, undefined);
      return declared.ok ? { ok: true, value: null } : declared;
    }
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
  return checkBodyWith(body, scopes, check, check);
}

/**
 * Checks an expression and gives its full type, which may be an array or a struct. A block gives the type of its final expression.
 * @param expr The expression.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks scalar expressions.
 * @returns Ok with the expression's type, or Err describing the first failure.
 */
export function checkTyped(expr: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (expr.kind === "block") return checkBodyWith(expr.body, scopes, check, (inner, innerScopes) => checkTyped(inner, innerScopes, check));
  return checkValue(expr, scopes, check);
}

/**
 * Checks a body like checkBody, but finds the type of its final expression with a given checker, so that a body can give an
 * array or struct type as well as a scalar one.
 * @param body The body.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks the statements' expressions.
 * @param result Finds the type of the final expression.
 * @returns Ok with the body's type, or Err describing the first failure in source order.
 */
export function checkBodyWith<T>(body: Body, scopes: Scopes, check: CheckExpr, result: (expr: Expr, scopes: Scopes) => Result<T, TuffError>): Result<T, TuffError> {
  return withScope(scopes, (scope) => {
    for (const statement of body.statements) {
      const done = checkStatement(statement, scope, scopes, check);
      if (!done.ok) return done;
    }
    return result(body.result, scopes);
  });
}

/** A checked module: its block of names, and the type of its final expression. */
interface ModuleCheck {
  /** The module's block, which holds its declarations. */
  scope: StaticScope;
  /** The type of the module's final expression. */
  type: ValueType;
}

/**
 * Checks a module's body in a block that shares the module's imports, and gives back that block so that its exports can be read.
 * @param body The module's body.
 * @param imports The block that holds the modules the body reads.
 * @param check Checks expressions, including the final expression.
 * @returns Ok with the module's block and the type of its final expression, or Err describing the first failure.
 */
export function checkModuleBody(body: Body, imports: StaticScope, check: CheckExpr): Result<ModuleCheck, TuffError> {
  const scopes: Scopes = [imports];
  return withScope(scopes, (scope) => {
    for (const statement of body.statements) {
      const done = checkStatement(statement, scope, scopes, check);
      if (!done.ok) return done;
    }
    const type = check(body.result, scopes);
    if (!type.ok) return type;
    return { ok: true, value: { scope, type: type.value } };
  });
}
