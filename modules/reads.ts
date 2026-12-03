import type { Body, Expr, Statement } from "../evaluator/ast/ast.ts";
import { childExprs } from "../evaluator/ast/walk.ts";

/**
 * Lists the modules that a body reads: each name that is a module key and is followed by a field read, as lib.x is. A name
 * declared in an enclosing block, or earlier in the same block, hides the module of that name, so it is not read.
 * @param body The parsed module.
 * @param modules The sources of all modules, by key.
 * @returns The distinct names of the modules read, in source order.
 */
export function moduleReads(body: Body, modules: Record<string, string>): string[] {
  const reads = new Set<string>();
  bodyReads(body, new Set(), modules, reads);
  return [...reads];
}

/**
 * Adds the modules read in a body. The body's own declarations are visible to the rest of the body only.
 * @param body The body.
 * @param outer The names declared by the enclosing blocks.
 * @param modules The sources of all modules, by key.
 * @param reads The set that receives the module names.
 */
function bodyReads(body: Body, outer: Set<string>, modules: Record<string, string>, reads: Set<string>): void {
  const scope = new Set(outer);
  for (const statement of body.statements) statementReads(statement, scope, modules, reads);
  exprReads(body.result, scope, modules, reads);
}

/**
 * Adds the modules read in a statement, and declares the names it declares in the scope it sits in.
 * @param statement The statement.
 * @param scope The names visible at the statement, which it may extend.
 * @param modules The sources of all modules, by key.
 * @param reads The set that receives the module names.
 */
function statementReads(statement: Statement, scope: Set<string>, modules: Record<string, string>, reads: Set<string>): void {
  switch (statement.kind) {
    case "let":
      if (statement.value.kind !== "ref") exprReads(statement.value, scope, modules, reads);
      scope.add(statement.name);
      return;
    case "assign":
    case "assignThrough":
      exprReads(statement.value, scope, modules, reads);
      return;
    case "assignPlace":
      exprReads(statement.target, scope, modules, reads);
      exprReads(statement.value, scope, modules, reads);
      return;
    case "struct":
    case "enum":
      scope.add(statement.name);
      return;
    case "typeAlias":
      return;

    case "fn": {
      scope.add(statement.name);
      const inner = new Set(scope);
      for (const param of statement.params) inner.add(param.name);
      exprReads(statement.body, inner, modules, reads);
      return;
    }
    case "block":
      bodyStatementsReads(statement.statements, scope, modules, reads);
      return;
    case "if":
      exprReads(statement.condition, scope, modules, reads);
      statementReads(statement.then, scope, modules, reads);
      statementReads(statement.otherwise, scope, modules, reads);
      return;
    case "while":
      exprReads(statement.condition, scope, modules, reads);
      statementReads(statement.body, scope, modules, reads);
      return;
  }
}

/**
 * Adds the modules read in the statements of a block, which has its own scope.
 * @param statements The block's statements.
 * @param scope The names visible at the block.
 * @param modules The sources of all modules, by key.
 * @param reads The set that receives the module names.
 */
function bodyStatementsReads(statements: Statement[], scope: Set<string>, modules: Record<string, string>, reads: Set<string>): void {
  const inner = new Set(scope);
  for (const statement of statements) statementReads(statement, inner, modules, reads);
}

/**
 * Adds the modules read in an expression and in the expressions inside it.
 * @param expr The expression.
 * @param scope The names visible at the expression.
 * @param modules The sources of all modules, by key.
 * @param reads The set that receives the module names.
 */
function exprReads(expr: Expr, scope: Set<string>, modules: Record<string, string>, reads: Set<string>): void {
  if (expr.kind === "field" && expr.base.kind === "name" && !scope.has(expr.base.name) && Object.hasOwn(modules, expr.base.name)) {
    reads.add(expr.base.name);
  }

  if (expr.kind === "block") {
    bodyReads(expr.body, scope, modules, reads);
    return;
  }
  for (const child of childExprs(expr)) exprReads(child, scope, modules, reads);
}
