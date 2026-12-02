// Static type checks, run between parsing and evaluation. A value is typed when it comes from a suffixed literal, a
// Bool, a comparison, or a variable declared with an annotation or with a typed initializer. An untyped integer takes
// the type it meets. The checker reports two typed values of different types, and a literal that does not fit. It records
// the nodes whose values the evaluator must check at run time: arithmetic results and assignments to typed variables.
import type { Expr, TypeMap, ValueBlock } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { integerFits, type TypeName } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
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
    case "literal": {
      if (typeof node.value === "boolean") return ok("Bool");
      if (expected !== undefined && node.suffix === undefined) {
        const fits = checkLiteralFits(node, expected);
        if (!fits.ok) return fits;
      }
      return ok(node.suffix);
    }
    case "variable":
      return ok(lookup(c, node.name));
    case "index": {
      const indexes = checkExprs(c, node.indexes);
      return indexes.ok ? ok(undefined) : indexes;
    }
    case "dereference": {
      const pointer = lookup(c, node.name);
      return ok(typeof pointer === "object" ? pointer.target : undefined);
    }
    case "unary": {
      const operand = checkExpr(c, node.operand);
      if (!operand.ok) return operand;
      if (node.operator === "!") return ok("Bool");
      if (operand.value === undefined || typeof operand.value === "object" || operand.value === "Bool") return ok(undefined);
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
      if (joined.value === undefined || typeof joined.value === "object" || joined.value === "Bool") return ok(undefined);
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
        if (branch.pattern !== "_" && typeof branch.pattern !== "boolean") {
          const fits = checkValueFits(branch.pattern, typeof subject.value === "string" ? subject.value : undefined, "typecheck.ts: checkExpr");
          if (!fits.ok) return fits;
        }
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
