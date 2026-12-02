import type { ArrayNode, Expr, LoopBody, Stmt } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { ok, type Result } from "../shared/result";
import { bindName, inScope, lookup, typeError, type Checker, type Typed } from "./typeState";

export function checkExprs(c: Checker, nodes: readonly Expr[]): Result<void, ProjectError> {
  for (const node of nodes) {
    const result = c.rules.expr(c, node);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

export function checkArray(c: Checker, node: ArrayNode): Result<void, ProjectError> {
  for (const element of node.elements) {
    const result = element.kind === "array" ? checkArray(c, element) : c.rules.expr(c, element);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

export function checkLoopBody(c: Checker, body: LoopBody): Result<void, ProjectError> {
  return inScope(c, (): Result<void, ProjectError> => {
    const statements = checkStatements(c, body.statements);
    if (!statements.ok) return statements;
    if (body.trailing === undefined) return ok(undefined);
    const trailing = c.rules.expr(c, body.trailing);
    return trailing.ok ? ok(undefined) : trailing;
  });
}

export function checkStatements(c: Checker, statements: readonly Stmt[]): Result<void, ProjectError> {
  for (const statement of statements) {
    const result = checkStatement(c, statement);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

export function checkStatement(c: Checker, statement: Stmt): Result<void, ProjectError> {
  switch (statement.kind) {
    case "let": {
      const init = statement.init;
      let initType: Typed = undefined;
      if (init.kind === "array") {
        const elements = checkArray(c, init);
        if (!elements.ok) return elements;
      } else if (init.kind !== "reference") {
        const value = c.rules.expr(c, init, statement.annotation);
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
        const value = c.rules.expr(c, statement.value);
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
      const value = c.rules.expr(c, statement.value);
      return value.ok ? ok(undefined) : value;
    }
    case "block":
      return inScope(c, () => checkStatements(c, statement.statements));
    case "if": {
      const condition = c.rules.expr(c, statement.condition);
      if (!condition.ok) return condition;
      const thenBranch = inScope(c, () => checkStatement(c, statement.then));
      if (!thenBranch.ok) return thenBranch;
      if (statement.otherwise === undefined) return ok(undefined);
      const elseBranch = statement.otherwise;
      return inScope(c, () => checkStatement(c, elseBranch));
    }
    case "while": {
      const condition = c.rules.expr(c, statement.condition);
      if (!condition.ok) return condition;
      return inScope(c, () => checkStatement(c, statement.body));
    }
  }
}
