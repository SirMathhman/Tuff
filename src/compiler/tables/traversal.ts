import type { CheckResult } from "../kinds.ts";
import type { Expression, Statement } from "../ast.ts";

/** What one traversal pass does with each node it visits: the first
 * callback failure stops the walk. Passes carry their tables by closure;
 * the walker decides order and coverage alone. */
export interface TraversalPass {
  onStatement: (statement: Statement) => CheckResult<undefined>;
  onExpression: (expression: Expression) => CheckResult<undefined>;
}

/**
 * The shared traversal: every statement and expression of a program, in
 * source order — a node's callback runs before its children are walked.
 * Both switches are exhaustive with no default: a new Statement or
 * Expression kind fails the build here, instead of silently escaping
 * every pass. Match patterns are literals or the wildcard; they hold
 * nothing to visit. The enclosing-namespace stack rides the descent as
 * a parameter — the namespace case pushes and pops it — and the passes
 * that read it hold the same array the walk's caller handed in.
 * @param statements - the statements to walk, in source order
 * @param pass - the callbacks each visited node runs through
 * @param stack - the enclosing-namespace stack, innermost last
 * @returns the first callback failure, or success
 */
export function walkStatements(
  statements: Statement[],
  pass: TraversalPass,
  stack: string[]
): CheckResult<undefined> {
  for (const statement of statements) {
    const visited = pass.onStatement(statement);
    if (!visited.isOk) return visited;
    const walked = walkStatement(statement, pass, stack);
    if (!walked.isOk) return walked;
  }
  return { isOk: true, value: undefined };
}

function walkStatement(
  statement: Statement,
  pass: TraversalPass,
  stack: string[]
): CheckResult<undefined> {
  if (statement.kind === "namespace") {
    // A namespace's declarations stand where the namespace stands: the
    // walk reaches them like the statements they sit among, so every
    // pass sees a namespaced struct, alias, and fn where it sees a bare
    // one — with the qualified names the parser stamped on them. The
    // namespace's path joins the enclosing-namespace stack for the
    // descent, so a validate-pass reference inside the body resolves
    // against it; the pop rides the finally block, leaving the stack as
    // the walk found it whether the descent fails, returns, or throws.
    stack.push(statement.name);
    try {
      return walkStatements(statement.declarations, pass, stack);
    } finally {
      stack.pop();
    }
  }
  if (statement.kind === "let") {
    // A declaration written without an initializer holds no expression
    // to walk: the pass has already seen the statement itself.
    return statement.init !== undefined
      ? walkExpression(statement.init, pass, stack)
      : { isOk: true, value: undefined };
  }
  if (statement.kind === "fn") {
    return walkExpression(statement.body, pass, stack);
  }
  if (statement.kind === "object") {
    // An object's declarations stand where the object stands, like the
    // statements of a fn body's list: the walk reaches each in turn, and
    // the enclosing-namespace stack — when a namespace encloses the
    // object — rides the descent for the visibility gate.
    return walkStatements(statement.declarations, pass, stack);
  }
  if (statement.kind === "expr") {
    return walkExpression(statement.expression, pass, stack);
  }
  if (statement.kind === "block") {
    return walkStatements(statement.statements, pass, stack);
  }
  if (statement.kind === "while") {
    const condition = walkExpression(statement.condition, pass, stack);
    if (!condition.isOk) return condition;
    return walkStatement(statement.body, pass, stack);
  }
  if (statement.kind === "struct" || statement.kind === "typeAlias") {
    // A declaration holds types, not statements or expressions; the pass
    // callback has already seen it.
    return { isOk: true, value: undefined };
  }
  const unvisited: never = statement;
  return unvisited;
}

function walkExpression(
  expression: Expression,
  pass: TraversalPass,
  stack: string[]
): CheckResult<undefined> {
  const visited = pass.onExpression(expression);
  if (!visited.isOk) return visited;
  switch (expression.kind) {
    case "number":
    case "boolean":
    case "character":
    case "string":
    case "identifier":
      return { isOk: true, value: undefined };
    case "namedView":
      // The resolved viewOf rides the declaration's own node, already
      // visited where the declaration stands; no source remains to walk.
      return { isOk: true, value: undefined };
    case "blockExpr":
      return walkStatements(expression.statements, pass, stack);
    case "borrow":
    case "deref":
    case "unary":
    case "is":
      return walkExpression(expression.operand, pass, stack);
    case "binary": {
      const left = walkExpression(expression.left, pass, stack);
      if (!left.isOk) return left;
      return walkExpression(expression.right, pass, stack);
    }
    case "assign": {
      const target = walkExpression(expression.target, pass, stack);
      if (!target.isOk) return target;
      return walkExpression(expression.value, pass, stack);
    }
    case "call": {
      const callee = walkExpression(expression.callee, pass, stack);
      if (!callee.isOk) return callee;
      for (const arg of expression.args) {
        const walked = walkExpression(arg, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "member":
      return walkExpression(expression.object, pass, stack);
    case "index": {
      const object = walkExpression(expression.object, pass, stack);
      if (!object.isOk) return object;
      return walkExpression(expression.index, pass, stack);
    }
    case "array": {
      for (const element of expression.elements) {
        const walked = walkExpression(element, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "structLiteral": {
      for (const field of expression.fields) {
        const walked = walkExpression(field.value, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
    case "if": {
      const condition = walkExpression(expression.condition, pass, stack);
      if (!condition.isOk) return condition;
      const then = walkExpression(expression.then, pass, stack);
      if (!then.isOk) return then;
      return walkExpression(expression.alternative, pass, stack);
    }
    case "match": {
      const scrutinee = walkExpression(expression.scrutinee, pass, stack);
      if (!scrutinee.isOk) return scrutinee;
      for (const clause of expression.cases) {
        const walked = walkExpression(clause.body, pass, stack);
        if (!walked.isOk) return walked;
      }
      return { isOk: true, value: undefined };
    }
  }
  const unvisited: never = expression;
  return unvisited;
}