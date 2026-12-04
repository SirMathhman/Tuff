import type { Body, Expr, Statement } from "./ast.ts";

/**
 * Lists the expressions directly inside an expression, in source order. A block contributes none here,
 * because its contents are statements; expressionInto walks those.
 * @param expr The expression whose children are listed.
 * @returns The direct child expressions.
 */
export function childExprs(expr: Expr): Expr[] {
  switch (expr.kind) {
    case "literal":
    case "name":
    case "this":
    case "deref":
    case "variant":
    case "block":
      return [];
    case "array":
      return expr.elements;
    case "index":
      return [expr.base, expr.index];
    case "field":
      return [expr.base];
    case "structLiteral":
      return expr.fields.map((init) => init.value);

    case "call": {
      const args = expr.args.filter((arg): arg is Expr => arg.kind !== "ref");
      return expr.callee === undefined ? args : [expr.callee, ...args];
    }
    case "not":
    case "negate":
      return [expr.operand];
    case "is":
      return [expr.operand];
    case "chain":
      return [expr.first, ...expr.links.map((link) => link.operand)];
    case "compare":
      return [expr.left, expr.right];
    case "if":
      return [expr.condition, expr.then, expr.otherwise];
    case "match":
      return [expr.scrutinee, ...expr.cases.map((matchCase) => matchCase.body)];
    case "fn":
      return [expr.body];
  }
}

/**
 * Adds an expression, then every expression nested inside it, to a list in source order.
 * @param expr The expression to add.
 * @param out The list that receives the expressions.
 */
function expressionInto(expr: Expr, out: Expr[]): void {
  out.push(expr);

  if (expr.kind === "block") {
    bodyInto(expr.body, out);
    return;
  }
  for (const child of childExprs(expr)) expressionInto(child, out);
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
    case "assignPlace":
      expressionInto(statement.target, out);
      expressionInto(statement.value, out);
      return;
    case "struct":
    case "enum":
    case "typeAlias":
      return;
    case "fn":
      expressionInto(statement.body, out);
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
