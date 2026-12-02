import type { ArrayNode, Expr, LoopBody, ReferenceNode, Stmt } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { } from "../shared/operations";
import { ok, type Result } from "../shared/result";
import { sameTy, tyText } from "../shared/types";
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
    case "let":
      return checkLet(c, statement);
    case "assign":
      return checkAssign(c, statement);
    case "break":
      return checkBreak(c, statement.value);
    case "block":
      return inScope(c, () => checkStatements(c, statement.statements));
    case "if":
      return checkIfStatement(c, statement.condition, statement.then, statement.otherwise);
    case "while":
      return checkWhile(c, statement.condition, statement.body);
  }
}

// A binding takes the type of its annotation or of its initializer. An unannotated one with no known type is an I32,
// and its run-time check then applies to integer values only.
function checkLet(c: Checker, statement: Extract<Stmt, { kind: "let" }>): Result<void, ProjectError> {
  const init = statement.init;
  let initType: Typed = undefined;
  if (init.kind === "array") {
    const elements = checkArray(c, init);
    if (!elements.ok) return elements;
  } else if (init.kind === "reference") {
    initType = referenceType(c, init);
  } else {
    const value = c.rules.expr(c, init, typeof statement.annotation === "string" ? statement.annotation : undefined);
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
  const defaulted = annotation === undefined && initType === undefined && init.kind !== "array" && init.kind !== "reference";
  if (defaulted) c.types.set(statement, "I32");
  bindName(c, statement.name, annotation ?? initType ?? (defaulted ? "I32" : undefined), defaulted);
  return ok(undefined);
}

function checkAssign(c: Checker, statement: Extract<Stmt, { kind: "assign" }>): Result<void, ProjectError> {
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
  const target = assignTarget(c, statement, valueType);
  if (!target.ok) return target;
  const type = target.value;
  if (type !== undefined && valueType !== undefined && !sameTy(type, valueType)) {
    return typeError(
      `cannot assign a ${tyText(valueType)} value to ${JSON.stringify(statement.name)} of type ${tyText(type)}`,
      "A variable keeps the type it was declared with, so a value of another type cannot replace it.",
      `Assign a value of type ${tyText(type)}, or declare a new variable of type ${tyText(valueType)}.`,
    );
  }
  if (typeof type === "string") c.types.set(statement, type);
  return ok(undefined);
}

// The type the assigned value must have: the target of a write through a '*mut' reference, or the type of a whole
// variable. A write through a shared reference is an error here, and a defaulted variable takes a boolean at run time.
function assignTarget(c: Checker, statement: Extract<Stmt, { kind: "assign" }>, valueType: Typed): Result<Typed, ProjectError> {
  if (statement.throughReference) {
    const pointer = lookup(c, statement.name);
    if (typeof pointer !== "object") return ok(undefined);
    if (!pointer.mutable) {
      return typeError(
        `cannot assign through immutable reference ${JSON.stringify(statement.name)}`,
        "A reference made with '&' reads only, so writing through it would change a value it was not granted.",
        `Declare the reference as '*mut' with '&mut' to write through it.`,
      );
    }
    return ok(pointer.target);
  }
  if (statement.indexes.length !== 0) return ok(undefined);
  const found = lookupBinding(c, statement.name);
  if (found?.defaulted && valueType === "Bool") return ok(undefined);
  return ok(typeof found?.type === "string" ? found.type : undefined);
}

function checkBreak(c: Checker, valueNode: Expr | undefined): Result<void, ProjectError> {
  if (valueNode === undefined) return ok(undefined);
  const value = c.rules.expr(c, valueNode);
  return value.ok ? ok(undefined) : value;
}

function checkIfStatement(c: Checker, conditionNode: Expr, thenNode: Stmt, elseNode: Stmt | undefined): Result<void, ProjectError> {
  const condition = c.rules.expr(c, conditionNode);
  if (!condition.ok) return condition;
  const thenBranch = inScope(c, () => checkStatement(c, thenNode));
  if (!thenBranch.ok) return thenBranch;
  if (elseNode === undefined) return ok(undefined);
  return inScope(c, () => checkStatement(c, elseNode));
}

function checkWhile(c: Checker, conditionNode: Expr, body: Stmt): Result<void, ProjectError> {
  const condition = c.rules.expr(c, conditionNode);
  if (!condition.ok) return condition;
  return inScope(c, () => checkStatement(c, body));
}
