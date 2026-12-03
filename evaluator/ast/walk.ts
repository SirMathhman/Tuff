import type { Body, Expr, Statement } from "./ast.ts";

/**
 * Adds an expression, then every expression nested inside it, to a list in source order.
 * @param expr The expression to add.
 * @param out The list that receives the expressions.
 */
function expressionInto(expr: Expr, out: Expr[]): void {
  out.push(expr);

  switch (expr.kind) {
    case "literal":
    case "name":
    case "deref":
      return;
    case "not":
      expressionInto(expr.operand, out);
      return;
    case "chain":
      expressionInto(expr.first, out);
      for (const link of expr.links) expressionInto(link.operand, out);
      return;
    case "compare":
      expressionInto(expr.left, out);
      expressionInto(expr.right, out);
      return;
    case "block":
      bodyInto(expr.body, out);
      return;
    case "if":
      expressionInto(expr.condition, out);
      expressionInto(expr.then, out);
      expressionInto(expr.otherwise, out);
      return;
    case "match":
      expressionInto(expr.scrutinee, out);
      for (const matchCase of expr.cases) expressionInto(matchCase.body, out);
      return;
  }
}

/**
 * Adds every expression inside a statement to a list in source order.
 * @param statement The statement to walk.
 * @param out The list that receives the expressions.
 */
function statementInto(statement: Statement, out: Expr[]): void {
  switch (statement.kind) {
    case "let":
      if (statement.value.kind !== "ref") expressionInto(statement.value, out);
      return;
    case "assign":
    case "assignThrough":
      expressionInto(statement.value, out);
      return;
    case "block":
      for (const inner of statement.statements) statementInto(inner, out);
      return;
    case "if":
      expressionInto(statement.condition, out);
      statementInto(statement.then, out);
      statementInto(statement.otherwise, out);
      return;
    case "while":
      expressionInto(statement.condition, out);
      statementInto(statement.body, out);
      return;
  }
}

/**
 * Adds every expression in a body to a list in source order: its statements, then its final expression.
 * @param body The body to walk.
 * @param out The list that receives the expressions.
 */
function bodyInto(body: Body, out: Expr[]): void {
  for (const statement of body.statements) statementInto(statement, out);
  expressionInto(body.result, out);
}

/**
 * Lists every expression in a body, including those nested in blocks, conditionals, loops and operands.
 * Validation passes use this one traversal, so a new kind of node is added in one place.
 * @param body The body to walk.
 * @returns The expressions in source order, each outer expression before the ones it contains.
 */
export function expressionsOf(body: Body): Expr[] {
  const out: Expr[] = [];
  bodyInto(body, out);
  return out;
}
