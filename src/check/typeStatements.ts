import type { ArrayNode, Expr, LoopBody, ReferenceNode, Stmt } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { sameTy, tyText } from "../shared/operations";
import { ok, type Result } from "../shared/result";
import { bindName, inScope, lookup, lookupBinding, typeError, type Checker, type Typed } from "./typeState";

// The type of '&x' or '&mut x': a reference to a variable of scalar type. A reference to anything else is untyped here.
function referenceType(c: Checker, node: ReferenceNode): Typed {
  const target = lookup(c, node.name);
  return typeof target === "string" && target !== "Bool" ? { target, mutable: node.mutable } : undefined;
}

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
      } else if (init.kind === "reference") {
        initType = referenceType(c, init);
      } else {
        const annotation = statement.annotation;
        const value = c.rules.expr(c, init, typeof annotation === "string" ? annotation : undefined);
        if (!value.ok) return value;
        initType = value.value;
      }
      const annotation = statement.annotation;
      if (annotation !== undefined && initType !== undefined && !sameTy(annotation, initType)) {
        return typeError(
          `cannot initialise ${JSON.stringify(statement.name)} of type ${tyText(annotation)} with a ${tyText(initType)} value`,
          "A variable declared with a type keeps that type, so its initial value must have the same type.",
          `Give the value type ${tyText(annotation)}, or change the annotation to ${tyText(initType)}.`,
        );
      }
      // An unannotated binding with no known type is an I32. The run-time check then applies to integer values only.
      const defaulted = annotation === undefined && initType === undefined && init.kind !== "array" && init.kind !== "reference";
      if (defaulted) c.types.set(statement, "I32");
      bindName(c, statement.name, annotation ?? initType ?? (defaulted ? "I32" : undefined), defaulted);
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
      let target: Typed = undefined;
      if (statement.throughReference) {
        const pointer = lookup(c, statement.name);
        if (typeof pointer === "object") {
          if (!pointer.mutable) {
            return typeError(
              `cannot assign through immutable reference ${JSON.stringify(statement.name)}`,
              "A reference made with '&' reads only, so writing through it would change a value it was not granted.",
              `Declare the reference as '*mut' with '&mut' to write through it.`,
            );
          }
          target = pointer.target;
        }
      } else if (statement.indexes.length === 0) {
        const found = lookupBinding(c, statement.name);
        target = typeof found?.type === "string" ? found.type : undefined;
        // A defaulted variable reports a boolean at run time, with the message for an integer variable.
        if (found?.defaulted && valueType === "Bool") target = undefined;
      }
      if (target !== undefined && valueType !== undefined && !sameTy(target, valueType)) {
        return typeError(
          `cannot assign a ${tyText(valueType)} value to ${JSON.stringify(statement.name)} of type ${tyText(target)}`,
          "A variable keeps the type it was declared with, so a value of another type cannot replace it.",
          `Assign a value of type ${tyText(target)}, or declare a new variable of type ${tyText(valueType)}.`,
        );
      }
      if (typeof target === "string") c.types.set(statement, target);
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
