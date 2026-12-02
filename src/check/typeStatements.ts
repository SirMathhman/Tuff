import type { ArrayNode, Expr, LoopBody, ReferenceNode, Stmt } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { ok, type Result } from "../shared/result";
import { isArrayType, isRefType, sameTy, tyText, type ArrayType, type Ty } from "../shared/types";
import { bindName, inScope, joinBranches, lookup, lookupBinding, typeError, type Branch, type Checker, type Typed } from "./typeState";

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

// The type of an array literal: an array of its common element type and its length. Elements with no known type
// adopt the type of the others, and an untyped array has no type here.
export function checkArray(c: Checker, node: ArrayNode): Result<Typed, ProjectError> {
  const elements: Branch[] = [];
  for (const element of node.elements) {
    const type = element.kind === "array" ? checkArray(c, element) : c.rules.expr(c, element);
    if (!type.ok) return type;
    elements.push({ node: element, type: type.value });
  }
  const common = joinBranches(elements, "elements of the array");
  if (!common.ok || common.value === undefined) return common;
  return ok({ element: common.value, length: node.elements.length });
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

// The default type of an unannotated binding whose initializer has no known type: I32, or for an array, an array of
// I32 elements with the same length (nested arrays default the same way).
function defaultType(init: ArrayNode | Expr | ReferenceNode): Ty {
  if (init.kind !== "array") return "I32";
  return defaultArrayType(init);
}

function defaultArrayType(node: ArrayNode): ArrayType {
  const nested = node.elements.filter((element): element is ArrayNode => element.kind === "array");
  const first = nested[0];
  const element: Ty = first !== undefined && nested.length === node.elements.length ? defaultArrayType(first) : "I32";
  return { element, length: node.elements.length };
}

// A binding takes the type of its annotation or of its initializer. An unannotated one with no known type takes its
// default type, and its run-time check then applies to integer values only.
function checkLet(c: Checker, statement: Extract<Stmt, { kind: "let" }>): Result<void, ProjectError> {
  const init = statement.init;
  let initType: Typed;
  if (init.kind === "array") {
    const elements = checkArray(c, init);
    if (!elements.ok) return elements;
    initType = elements.value;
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
  const defaulted = annotation === undefined && initType === undefined && init.kind !== "reference";
  if (defaulted) c.types.set(statement, "I32");
  bindName(c, statement.name, annotation ?? initType ?? (defaulted ? defaultType(init) : undefined), defaulted);
  return ok(undefined);
}

function checkAssign(c: Checker, statement: Extract<Stmt, { kind: "assign" }>): Result<void, ProjectError> {
  const indexes = checkExprs(c, statement.indexes);
  if (!indexes.ok) return indexes;
  let valueType: Typed;
  if (statement.value.kind === "array") {
    const elements = checkArray(c, statement.value);
    if (!elements.ok) return elements;
    valueType = elements.value;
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
  if (type !== undefined) c.types.set(statement, type);
  return ok(undefined);
}

// The type the assigned value must have: the target of a write through a '*mut' reference, the element type an
// indexed write reaches, or the type of a whole variable. A write through a shared reference is an error here, and a
// defaulted variable takes a boolean at run time.
function assignTarget(c: Checker, statement: Extract<Stmt, { kind: "assign" }>, valueType: Typed): Result<Typed, ProjectError> {
  if (statement.throughReference) {
    const pointer = lookup(c, statement.name);
    if (pointer === undefined || !isRefType(pointer)) return ok(undefined);
    if (!pointer.mutable) {
      return typeError(
        `cannot assign through immutable reference ${JSON.stringify(statement.name)}`,
        "A reference made with '&' reads only, so writing through it would change a value it was not granted.",
        `Declare the reference as '*mut' with '&mut' to write through it.`,
      );
    }
    return ok(pointer.target);
  }
  const found = lookupBinding(c, statement.name);
  if (found?.defaulted && valueType === "Bool") return ok(undefined);
  let type: Typed = found?.type;
  for (let depth = 0; depth < statement.indexes.length; depth++) {
    if (type === undefined || !isArrayType(type)) return ok(undefined);
    type = type.element;
  }
  return ok(type);
}

// A break's value flows out of the innermost loop, which collects it for the loop's type.
function checkBreak(c: Checker, valueNode: Expr | undefined): Result<void, ProjectError> {
  if (valueNode === undefined) return ok(undefined);
  const value = c.rules.expr(c, valueNode);
  if (!value.ok) return value;
  c.loops[c.loops.length - 1]?.push({ node: valueNode, type: value.value });
  return ok(undefined);
}

function checkIfStatement(c: Checker, conditionNode: Expr, thenNode: Stmt, elseNode: Stmt | undefined): Result<void, ProjectError> {
  const condition = c.rules.expr(c, conditionNode);
  if (!condition.ok) return condition;
  const thenBranch = inScope(c, () => checkStatement(c, thenNode));
  if (!thenBranch.ok) return thenBranch;
  if (elseNode === undefined) return ok(undefined);
  return inScope(c, () => checkStatement(c, elseNode));
}

// A while collects no break values, so a break inside it does not reach an enclosing loop.
function checkWhile(c: Checker, conditionNode: Expr, body: Stmt): Result<void, ProjectError> {
  const condition = c.rules.expr(c, conditionNode);
  if (!condition.ok) return condition;
  c.loops.push([]);
  const checked = inScope(c, () => checkStatement(c, body));
  c.loops.pop();
  return checked;
}
