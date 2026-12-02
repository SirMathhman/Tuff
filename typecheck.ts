// Static type checks, run between parsing and evaluation. A value is typed when it comes from a suffixed literal, a
// Bool, a comparison, or a variable declared with an annotation or with a typed initializer. An untyped integer takes
// the type it meets. The checker reports two typed values of different types, and a literal that does not fit. It records
// the nodes whose values the evaluator must check at run time: arithmetic results and assignments to typed variables.
import type { ArrayNode, Expr, LoopBody, Stmt, TypeMap, ValueBlock } from "./ast.ts";
import type { ProjectError } from "./errors.ts";
import { integerFits, type TypeName } from "./operations.ts";
import { err, ok, type Result } from "./result.ts";

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
type Typed = TypeName | undefined;

// The scopes mirror the evaluator's: one for the program, and one for each block, branch and loop pass.
type Checker = { readonly scopes: Map<string, Typed>[]; readonly types: TypeMap };

const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// Checks the whole program and returns the types the evaluator needs, or the first static type error.
export function checkProgram(program: ValueBlock): Result<TypeMap, ProjectError> {
  const c: Checker = { scopes: [new Map()], types: new Map() };
  const statements = checkStatements(c, program.statements);
  if (!statements.ok) return statements;
  const result = checkExpr(c, program.result);
  if (!result.ok) return result;
  return ok(c.types);
}

function inScope<T>(c: Checker, run: () => Result<T, ProjectError>): Result<T, ProjectError> {
  c.scopes.push(new Map());
  const result = run();
  c.scopes.pop();
  return result;
}

function lookup(c: Checker, name: string): Typed {
  for (let index = c.scopes.length - 1; index >= 0; index--) {
    const scope = c.scopes[index];
    if (scope?.has(name)) return scope.get(name);
  }
  return undefined;
}

function bindName(c: Checker, name: string, type: Typed): void {
  c.scopes[c.scopes.length - 1]?.set(name, type);
}

function typeError(what: string, why: string, how: string): Result<never, ProjectError> {
  return err({ code: "type", what, where: "typecheck.ts: check", why, how });
}

// An untyped integer literal next to a typed value must fit that type.
function checkLiteralFits(node: Expr, type: TypeName): Result<void, ProjectError> {
  if (node.kind !== "literal" || typeof node.value === "boolean" || type === "Bool") return ok(undefined);
  if (integerFits(node.value, type)) return ok(undefined);
  return err({
    code: "range",
    what: `integer ${node.value} does not fit in ${type}`,
    where: "typecheck.ts: checkLiteralFits",
    why: `An untyped integer takes the type of the value it meets, so it must fit ${type}.`,
    how: `Use a value that fits ${type}, or give the other value a wider type.`,
  });
}

// Joins the types of the two operands of an operator. Two different types are an error, and an untyped operand
// adopts the type of the other one, after its literal (if any) is checked against that type.
function joinOperands(leftNode: Expr, left: Typed, rightNode: Expr, right: Typed, operator: string): Result<Typed, ProjectError> {
  // A Bool meets no integer here; the evaluator reports that kind mismatch when it runs the operation.
  if (left === "Bool" || right === "Bool") return ok(undefined);
  if (left !== undefined && right !== undefined) {
    if (left !== right) {
      return typeError(
        `cannot apply '${operator}' to ${left} and ${right}`,
        "Two values combine only when they have the same type, and each typed value keeps its type.",
        `Use two values of type ${left}, or convert one of them with a literal of the other type.`,
      );
    }
    return ok(left);
  }
  if (left !== undefined) {
    const fits = checkLiteralFits(rightNode, left);
    if (!fits.ok) return fits;
    return ok(left);
  }
  if (right !== undefined) {
    const fits = checkLiteralFits(leftNode, right);
    if (!fits.ok) return fits;
    return ok(right);
  }
  return ok(undefined);
}

function checkExprs(c: Checker, nodes: readonly Expr[]): Result<void, ProjectError> {
  for (const node of nodes) {
    const result = checkExpr(c, node);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

function checkArray(c: Checker, node: ArrayNode): Result<void, ProjectError> {
  for (const element of node.elements) {
    const result = element.kind === "array" ? checkArray(c, element) : checkExpr(c, element);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

function checkExpr(c: Checker, node: Expr): Result<Typed, ProjectError> {
  switch (node.kind) {
    case "literal":
      return ok(typeof node.value === "boolean" ? "Bool" : node.suffix);
    case "variable":
      return ok(lookup(c, node.name));
    case "index": {
      const indexes = checkExprs(c, node.indexes);
      return indexes.ok ? ok(undefined) : indexes;
    }
    case "dereference":
      return ok(undefined);
    case "unary": {
      const operand = checkExpr(c, node.operand);
      if (!operand.ok) return operand;
      if (node.operator === "!") return ok("Bool");
      if (operand.value === undefined || operand.value === "Bool") return ok(undefined);
      c.types.set(node, operand.value);
      return ok(operand.value);
    }
    case "binary": {
      const left = checkExpr(c, node.left);
      if (!left.ok) return left;
      const right = checkExpr(c, node.right);
      if (!right.ok) return right;
      const joined = joinOperands(node.left, left.value, node.right, right.value, node.operator);
      if (!joined.ok) return joined;
      if (COMPARISON_OPERATORS.has(node.operator)) return ok("Bool");
      if (joined.value === undefined || joined.value === "Bool") return ok(undefined);
      c.types.set(node, joined.value);
      return ok(joined.value);
    }
    case "logical": {
      const left = checkExpr(c, node.left);
      if (!left.ok) return left;
      const right = checkExpr(c, node.right);
      if (!right.ok) return right;
      return ok("Bool");
    }
    case "block":
      return inScope(c, (): Result<Typed, ProjectError> => {
        const statements = checkStatements(c, node.block.statements);
        if (!statements.ok) return statements;
        return checkExpr(c, node.block.result);
      });
    case "if": {
      const parts = checkExprs(c, [node.condition, node.then, node.otherwise]);
      return parts.ok ? ok(undefined) : parts;
    }
    case "match": {
      const subject = checkExpr(c, node.subject);
      if (!subject.ok) return subject;
      for (const branch of node.cases) {
        const body = checkExpr(c, branch.body);
        if (!body.ok) return body;
      }
      return ok(undefined);
    }
    case "loop": {
      const body = checkLoopBody(c, node.body);
      return body.ok ? ok(undefined) : body;
    }
    case "missing":
      return ok(undefined);
  }
}

function checkLoopBody(c: Checker, body: LoopBody): Result<void, ProjectError> {
  return inScope(c, (): Result<void, ProjectError> => {
    const statements = checkStatements(c, body.statements);
    if (!statements.ok) return statements;
    if (body.trailing === undefined) return ok(undefined);
    const trailing = checkExpr(c, body.trailing);
    return trailing.ok ? ok(undefined) : trailing;
  });
}

function checkStatements(c: Checker, statements: readonly Stmt[]): Result<void, ProjectError> {
  for (const statement of statements) {
    const result = checkStatement(c, statement);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

function checkStatement(c: Checker, statement: Stmt): Result<void, ProjectError> {
  switch (statement.kind) {
    case "let": {
      const init = statement.init;
      let initType: Typed = undefined;
      if (init.kind === "array") {
        const elements = checkArray(c, init);
        if (!elements.ok) return elements;
      } else if (init.kind !== "reference") {
        const value = checkExpr(c, init);
        if (!value.ok) return value;
        initType = value.value;
      }
      const annotation = statement.annotation;
      if (annotation !== undefined && initType !== undefined && initType !== annotation) {
        return typeError(
          `cannot initialise ${JSON.stringify(statement.name)} of type ${annotation} with a ${initType} value`,
          "A variable declared with a type keeps that type, so its initial value must have the same type.",
          `Give the value type ${annotation}, or change the annotation to ${initType}.`,
        );
      }
      bindName(c, statement.name, annotation ?? initType);
      return ok(undefined);
    }
    case "assign": {
      const indexes = checkExprs(c, statement.indexes);
      if (!indexes.ok) return indexes;
      let valueType: Typed = undefined;
      if (statement.value.kind === "array") {
        const elements = checkArray(c, statement.value);
        if (!elements.ok) return elements;
      } else {
        const value = checkExpr(c, statement.value);
        if (!value.ok) return value;
        valueType = value.value;
      }
      const whole = !statement.throughReference && statement.indexes.length === 0;
      const target = whole ? lookup(c, statement.name) : undefined;
      if (target !== undefined && valueType !== undefined && target !== valueType) {
        return typeError(
          `cannot assign a ${valueType} value to ${JSON.stringify(statement.name)} of type ${target}`,
          "A variable keeps the type it was declared with, so a value of another type cannot replace it.",
          `Assign a value of type ${target}, or declare a new variable of type ${valueType}.`,
        );
      }
      if (target !== undefined) c.types.set(statement, target);
      return ok(undefined);
    }
    case "break": {
      if (statement.value === undefined) return ok(undefined);
      const value = checkExpr(c, statement.value);
      return value.ok ? ok(undefined) : value;
    }
    case "block":
      return inScope(c, () => checkStatements(c, statement.statements));
    case "if": {
      const condition = checkExpr(c, statement.condition);
      if (!condition.ok) return condition;
      const thenBranch = inScope(c, () => checkStatement(c, statement.then));
      if (!thenBranch.ok) return thenBranch;
      if (statement.otherwise === undefined) return ok(undefined);
      const elseBranch = statement.otherwise;
      return inScope(c, () => checkStatement(c, elseBranch));
    }
    case "while": {
      const condition = checkExpr(c, statement.condition);
      if (!condition.ok) return condition;
      return inScope(c, () => checkStatement(c, statement.body));
    }
  }
}
