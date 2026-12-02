// Static type checks, run between parsing and evaluation. A value is typed when it comes from a suffixed literal, a
// Bool, a comparison, or a variable declared with an annotation or with a typed initializer. An untyped integer takes
// the type it meets. The checker reports two typed values of different types, and a literal that does not fit. It records
// the nodes whose values the evaluator must check at run time: arithmetic results and assignments to typed variables.
import type { Expr, LoopBody, MatchCase, TypeMap, ValueBlock } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { integerFits } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
import { type TypeName } from "../shared/types";
import { inScope, lookup, typeError, type Checker, type Typed } from "./typeState";
import { checkExprs, checkLoopBody, checkStatements } from "./typeStatements";

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
// The scopes mirror the evaluator's: one for the program, and one for each block, branch and loop pass.
const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// Checks the whole program and returns the types the evaluator needs, or the first static type error.
export function checkProgram(program: ValueBlock): Result<TypeMap, ProjectError> {
  const c: Checker = { scopes: [new Map()], types: new Map(), rules: { expr: checkExpr } };
  const statements = checkStatements(c, program.statements);
  if (!statements.ok) return statements;
  const result = checkExpr(c, program.result);
  if (!result.ok) return result;
  return ok(c.types);
}

// An integer value, such as an untyped literal or a case pattern, must fit the type it meets. A Bool or no type is not checked here.
function checkValueFits(value: number | bigint, type: TypeName | undefined, where: string): Result<void, ProjectError> {
  if (type === undefined || type === "Bool" || integerFits(value, type)) return ok(undefined);
  return err({
    code: "range",
    what: `integer ${value} does not fit in ${type}`,
    where,
    why: `An untyped integer takes the type of the value it meets, so it must fit ${type}.`,
    how: `Use a value that fits ${type}, or give the other value a wider type.`,
  });
}

// An untyped integer literal next to a typed value must fit that type.
function checkLiteralFits(node: Expr, type: TypeName): Result<void, ProjectError> {
  if (node.kind !== "literal" || typeof node.value === "boolean") return ok(undefined);
  return checkValueFits(node.value, type, "typecheck.ts: checkLiteralFits");
}

// Joins the types of the two operands of an operator. Two different types are an error, and an untyped operand
// adopts the type of the other one, after its literal (if any) is checked against that type.
function joinOperands(leftNode: Expr, left: Typed, rightNode: Expr, right: Typed, operator: string): Result<Typed, ProjectError> {
  // A reference takes no arithmetic or comparison; the evaluator reports that when it runs.
  if (typeof left === "object" || typeof right === "object") return ok(undefined);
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

// The expected type is set only for an annotated initializer, and checks an untyped literal there statically.
function checkExpr(c: Checker, node: Expr, expected?: TypeName): Result<Typed, ProjectError> {
  switch (node.kind) {
    case "literal":
      return checkLiteral(node, expected);
    case "variable":
      return ok(lookup(c, node.name));
    case "index":
      return checkIndexRead(c, node.indexes);
    case "dereference":
      return checkDereference(c, node.name);
    case "unary":
      return checkUnary(c, node, node.operator, node.operand);
    case "binary":
      return checkBinary(c, node, node.left, node.right, node.operator);
    case "logical":
      return checkLogical(c, node.left, node.right);
    case "block":
      return checkBlockExpr(c, node.block);
    case "if":
      return checkIfExpr(c, node.condition, node.then, node.otherwise);
    case "match":
      return checkMatch(c, node.subject, node.cases);
    case "loop":
      return checkLoopExpr(c, node.body);
    case "missing":
      return ok(undefined);
  }
}

// A Bool literal is a Bool; an integer literal takes its suffix, and an untyped one is checked against an expected type.
function checkLiteral(node: Extract<Expr, { kind: "literal" }>, expected: TypeName | undefined): Result<Typed, ProjectError> {
  if (typeof node.value === "boolean") return ok("Bool");
  if (expected !== undefined && node.suffix === undefined) {
    const fits = checkLiteralFits(node, expected);
    if (!fits.ok) return fits;
  }
  return ok(node.suffix);
}

function checkIndexRead(c: Checker, indexes: readonly Expr[]): Result<Typed, ProjectError> {
  const checked = checkExprs(c, indexes);
  return checked.ok ? ok(undefined) : checked;
}

function checkDereference(c: Checker, name: string): Result<Typed, ProjectError> {
  const pointer = lookup(c, name);
  return ok(typeof pointer === "object" ? pointer.target : undefined);
}

// A unary result is typed only for an integer operand, since a Bool or an untyped operand is checked at run time.
function checkUnary(c: Checker, node: Expr, operator: "-" | "!", operandNode: Expr): Result<Typed, ProjectError> {
  const operand = checkExpr(c, operandNode);
  if (!operand.ok) return operand;
  if (operator === "!") return ok("Bool");
  if (operand.value === undefined || typeof operand.value === "object" || operand.value === "Bool") return ok(undefined);
  c.types.set(node, operand.value);
  return ok(operand.value);
}

// A comparison is a Bool. An arithmetic result is typed when it is an integer, and recorded for the run-time range check.
function checkBinary(c: Checker, node: Expr, leftNode: Expr, rightNode: Expr, operator: string): Result<Typed, ProjectError> {
  const left = checkExpr(c, leftNode);
  if (!left.ok) return left;
  const right = checkExpr(c, rightNode);
  if (!right.ok) return right;
  const joined = joinOperands(leftNode, left.value, rightNode, right.value, operator);
  if (!joined.ok) return joined;
  if (COMPARISON_OPERATORS.has(operator)) return ok("Bool");
  if (joined.value === undefined || typeof joined.value === "object" || joined.value === "Bool") return ok(undefined);
  c.types.set(node, joined.value);
  return ok(joined.value);
}

function checkLogical(c: Checker, leftNode: Expr, rightNode: Expr): Result<Typed, ProjectError> {
  const left = checkExpr(c, leftNode);
  if (!left.ok) return left;
  const right = checkExpr(c, rightNode);
  if (!right.ok) return right;
  return ok("Bool");
}

function checkBlockExpr(c: Checker, block: ValueBlock): Result<Typed, ProjectError> {
  return inScope(c, (): Result<Typed, ProjectError> => {
    const statements = checkStatements(c, block.statements);
    if (!statements.ok) return statements;
    return checkExpr(c, block.result);
  });
}

function checkIfExpr(c: Checker, condition: Expr, thenNode: Expr, otherwise: Expr): Result<Typed, ProjectError> {
  const parts = checkExprs(c, [condition, thenNode, otherwise]);
  return parts.ok ? ok(undefined) : parts;
}

// A case pattern must fit the subject's type when that type is known; each case body is checked.
function checkMatch(c: Checker, subjectNode: Expr, cases: readonly MatchCase[]): Result<Typed, ProjectError> {
  const subject = checkExpr(c, subjectNode);
  if (!subject.ok) return subject;
  for (const branch of cases) {
    if (branch.pattern !== "_" && typeof branch.pattern !== "boolean") {
      const fits = checkValueFits(branch.pattern, typeof subject.value === "string" ? subject.value : undefined, "typecheck.ts: checkExpr");
      if (!fits.ok) return fits;
    }
    const body = checkExpr(c, branch.body);
    if (!body.ok) return body;
  }
  return ok(undefined);
}

function checkLoopExpr(c: Checker, body: LoopBody): Result<Typed, ProjectError> {
  const checked = checkLoopBody(c, body);
  return checked.ok ? ok(undefined) : checked;
}
