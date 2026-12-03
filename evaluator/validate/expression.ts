import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { ChainExpr, CompareExpr, DerefExpr, Expr, IfExpr, LinkOp, NameExpr, NotExpr, Scalar } from "../ast/ast.ts";
import { typeMismatch } from "./errors.ts";
import { checkBody, checkCondition } from "./statement.ts";
import { checkMatch } from "./match.ts";
import { lookupStatic, type Scopes, type ValueType } from "./scope.ts";

/**
 * Reports the type of a scalar literal.
 * @param value The literal's value.
 * @returns "boolean" for true and false, otherwise "number".
 */
function literalType(value: Scalar): ValueType {
  return typeof value === "boolean" ? "boolean" : "number";
}

/**
 * Reports the type that the operands of an operator must have: booleans for && and ||, numbers otherwise.
 * @param op The operator.
 * @returns The required operand type.
 */
function requiredOf(op: LinkOp): ValueType {
  return op === "&&" || op === "||" ? "boolean" : "number";
}

/**
 * Finds the type of a name read as a value.
 * @param expr The name read.
 * @param scopes The enclosing blocks.
 * @returns Ok with the name's type, or Err if the name is undeclared or holds a reference.
 */
function nameType(expr: NameExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const binding = lookupStatic(scopes, expr.name);

  if (binding === undefined) {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" is not declared.`,
      context: `the name "${expr.name}" at position ${expr.position}`,
      why: "A name can be used only after a let declaration binds it in this block or an enclosing one.",
      fix: `Declare it with "let ${expr.name} = ...;" in this block or an enclosing one before using it.`,
    });
  }

  if (binding.kind === "reference") {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" holds a reference, and a reference cannot be used as a value.`,
      context: `the name "${expr.name}" at position ${expr.position}`,
      why: "A reference is an alias, not a value, so it cannot be combined with other values.",
      fix: `Read the value it points to with *${expr.name}.`,
    });
  }
  return { ok: true, value: binding.type };
}

/**
 * Finds the type of a dereference `*name`, which reads the scalar that a reference points at.
 * @param expr The dereference.
 * @param scopes The enclosing blocks.
 * @returns Ok with the referenced scalar's type, or Err if the name is not a reference to a scalar.
 */
function derefType(expr: DerefExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const binding = lookupStatic(scopes, expr.name);

  if (binding === undefined) {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" is not declared.`,
      context: `the name "${expr.name}" at position ${expr.position}`,
      why: "A dereference needs a reference, and a reference must be declared before it is used.",
      fix: "Declare a reference first, such as let r = &x;, before dereferencing it.",
    });
  }

  if (binding.kind === "scalar") {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" holds a ${binding.type}, not a reference.`,
      context: `the "*" applied to "${expr.name}" at position ${expr.position}`,
      why: '"*" reads through a reference, and this name holds a value instead.',
      fix: `Remove the "*", or bind a reference to it with let r = &${expr.name};.`,
    });
  }

  if (binding.target.kind === "reference") {
    return invalidSource(expr.position, {
      message: `Name "${expr.name}" refers to a reference, and only a value can be read here.`,
      context: `the "*" applied to "${expr.name}" at position ${expr.position}`,
      why: "A reference points at a value, and a reference to a reference cannot be read as a value.",
      fix: "Point the reference at a binding that holds a value.",
    });
  }
  return { ok: true, value: binding.target.type };
}

/**
 * Checks a chain of operands joined by one level's operators, left to right.
 * @param expr The chain.
 * @param scopes The enclosing blocks.
 * @returns Ok with the chain's type, or Err at the first operand of the wrong type.
 */
function chainType(expr: ChainExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const first = checkExpr(expr.first, scopes);
  if (!first.ok) return first;
  let leftType = first.value;

  for (const link of expr.links) {
    const right = checkExpr(link.operand, scopes);
    if (!right.ok) return right;
    const required = requiredOf(link.op);
    if (leftType !== required) return typeMismatch(leftType, required, link.position, link.op);
    if (right.value !== required) return typeMismatch(right.value, required, link.position, link.op);
    leftType = required;
  }
  return { ok: true, value: leftType };
}

/**
 * Checks a comparison: ordering needs numbers, and equality needs both sides of one type.
 * @param expr The comparison.
 * @param scopes The enclosing blocks.
 * @returns Ok with the boolean type, or Err if the operands cannot be compared.
 */
function compareType(expr: CompareExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const left = checkExpr(expr.left, scopes);
  if (!left.ok) return left;
  const right = checkExpr(expr.right, scopes);
  if (!right.ok) return right;

  if (expr.op !== "==" && expr.op !== "!=") {
    if (left.value !== "number" || right.value !== "number") {
      return invalidSource(expr.position, {
        message: `"${expr.op}" orders numbers, but one of its operands is a boolean.`,
        context: `the "${expr.op}" comparison at position ${expr.position}`,
        why: "Ordering compares numbers from smallest to largest, and a boolean has no such order.",
        fix: "Use == or != to compare booleans, or order numbers only.",
      });
    }
  } else if (left.value !== right.value) {
    return invalidSource(expr.position, {
      message: `"${expr.op}" needs both sides to have the same type, but found a ${left.value} and a ${right.value}.`,
      context: `the "${expr.op}" comparison at position ${expr.position}`,
      why: "Equality is defined only between two values of the same type, so a number never equals a boolean.",
      fix: "Compare two numbers, or two booleans.",
    });
  }
  return { ok: true, value: "boolean" };
}

/**
 * Checks a negation: its operand must be a boolean.
 * @param expr The negation.
 * @param scopes The enclosing blocks.
 * @returns Ok with the boolean type, or Err if the operand is a number.
 */
function notType(expr: NotExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const inner = checkExpr(expr.operand, scopes);
  if (!inner.ok) return inner;
  if (inner.value !== "boolean") return typeMismatch(inner.value, "boolean", expr.position, "!");
  return { ok: true, value: "boolean" };
}

/**
 * Checks a conditional: a boolean condition, and two branches of one type.
 * @param expr The conditional.
 * @param scopes The enclosing blocks.
 * @returns Ok with the branch type, or Err describing the failure.
 */
function ifType(expr: IfExpr, scopes: Scopes): Result<ValueType, TuffError> {
  const test = checkCondition(expr.condition, "if", expr.position, scopes, checkExpr);
  if (!test.ok) return test;
  const then = checkExpr(expr.then, scopes);
  if (!then.ok) return then;
  const otherwise = checkExpr(expr.otherwise, scopes);
  if (!otherwise.ok) return otherwise;

  if (then.value !== otherwise.value) {
    return invalidSource(expr.position, {
      message: `The branches of "if" have different types: a ${then.value} and a ${otherwise.value}.`,
      context: `the "if" at position ${expr.position}`,
      why: "The value of a conditional depends on which branch runs, so both branches must have the same type.",
      fix: "Make both branches produce a number, or both produce a boolean.",
    });
  }
  return then;
}

/**
 * Checks an expression in its scopes and returns the type it produces. Every branch is checked, even one that never runs.
 * @param expr The expression.
 * @param scopes The enclosing blocks, outermost first.
 * @returns Ok with the type, or Err describing the first failure in source order.
 */
export function checkExpr(expr: Expr, scopes: Scopes): Result<ValueType, TuffError> {
  switch (expr.kind) {
    case "literal":
      return { ok: true, value: literalType(expr.value) };
    case "name":
      return nameType(expr, scopes);
    case "deref":
      return derefType(expr, scopes);
    case "not":
      return notType(expr, scopes);
    case "chain":
      return chainType(expr, scopes);
    case "compare":
      return compareType(expr, scopes);
    case "block":
      return checkBody(expr.body, scopes, checkExpr);
    case "if":
      return ifType(expr, scopes);
    case "match":
      return checkMatch(expr, scopes, checkExpr);
  }
}
