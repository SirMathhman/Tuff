// Static type checks, run between parsing and evaluation. A value is typed when it comes from a suffixed literal, a
// Bool, a comparison, or a variable declared with an annotation or with a typed initializer. An untyped integer takes
// the type it meets. The checker reports two typed values of different types, and a literal that does not fit. It records
// the nodes whose values the evaluator must check at run time: arithmetic results and assignments to typed variables.
import type { Expr, LoopBody, MatchCase, TypeMap, ValueBlock } from "../shared/ast";
import { unknownName, type ProjectError } from "../shared/errors";
import { err, ok, type Result } from "../shared/result";
import { holdsReference, isArrayType, isRefType, sameTy, type FnSig, type StructField, type StructMember, type StructType, type TypeName } from "../shared/types";
import { checkLiteralFits, checkValueFits, inScope, joinBranches, lookup, lookupBinding, lookupFn, typeError, type Branch, type Checker, type FnFrame, type Typed } from "./typeState";
import { checkCall, checkExprs, checkFieldRead, checkLoopBody, checkMethodCall, checkStatements, checkStructLiteral, walkFieldTypes } from "./typeStatements";

// The type of an expression: a known type, or undefined for an untyped integer or a value that is not typed.
// The scopes mirror the evaluator's: one for the program, and one for each block, branch and loop pass.
const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// Checks the whole program and returns the types the evaluator needs, or the first static type error.
export function checkProgram(program: ValueBlock): Result<TypeMap, ProjectError> {
  const c: Checker = { scopes: [new Map()], fnScopes: [new Map()], structScopes: [new Map()], fnFrames: [], types: new Map(), loops: [], rules: { expr: checkExpr } };
  const statements = checkStatements(c, program.statements);
  if (!statements.ok) return statements;
  const result = checkExpr(c, program.result);
  if (!result.ok) return result;
  return ok(c.types);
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
      return checkVariable(c, node.name);
    case "index":
      return checkIndexRead(c, node.name, node.indexes);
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
      return checkRecorded(c, node, checkIfExpr(c, node.condition, node.then, node.otherwise));
    case "match":
      return checkRecorded(c, node, checkMatch(c, node.subject, node.cases));
    case "loop":
      return checkRecorded(c, node, checkLoopExpr(c, node.body));
    case "call": {
      const called = checkCall(c, node.name, node.args);
      if (!called.ok || node.fields.length === 0) return called;
      return walkFieldTypes(called.value, node.fields);
    }
    case "this":
      return checkThis(c, node);
    case "outerThis":
      return checkOuterThis(c, node, node.name);
    case "methodCall":
      return checkMethodCall(c, node.receiver, node.name, node.args);
    case "field":
      return checkFieldRead(c, node.name, node.fields);
    case "structLiteral":
      return checkStructLiteral(c, node.name, node.fields);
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

// An element read has the element type of the array it indexes, and an untyped array gives no type.
function checkIndexRead(c: Checker, name: string, indexes: readonly Expr[]): Result<Typed, ProjectError> {
  const checked = checkExprs(c, indexes);
  if (!checked.ok) return checked;
  let type: Typed = lookup(c, name);
  for (let depth = 0; depth < indexes.length; depth++) {
    if (type === undefined || !isArrayType(type)) return ok(undefined);
    type = type.element;
  }
  return ok(type);
}

// A bare 'this' is a struct of the bindings declared in its own block, named after the function it is in. Each binding is
// a field, an untyped integer is an I32, and a reference binding is refused, since a struct could outlive its target.
function checkThis(c: Checker, node: Expr): Result<Typed, ProjectError> {
  const frame = c.fnFrames[c.fnFrames.length - 1];
  if (frame === undefined) {
    return err({
      code: "name",
      what: "'this' is used outside a function",
      where: "typecheck.ts: checkThis",
      why: "A bare 'this' is named after the function whose body it is in, and this one is not in a function.",
      how: "Use 'this' inside a function body, or read a binding with this.NAME.",
    });
  }
  return blockStruct(c, frame, c.scopes.length - 1, node);
}

// 'NAME.this' is the struct of the body of the function NAME, which must enclose this point.
function checkOuterThis(c: Checker, node: Expr, name: string): Result<Typed, ProjectError> {
  let frame: FnFrame | undefined;
  for (const candidate of c.fnFrames) {
    if (candidate.name === name) frame = candidate;
  }
  if (frame === undefined) {
    return err({
      code: "name",
      what: `'${name}.this' is used outside the body of ${name}`,
      where: "typecheck.ts: checkOuterThis",
      why: "'NAME.this' names the struct of the body of the function NAME, so it is valid only inside that body.",
      how: "Use 'NAME.this' inside the body of the function NAME.",
    });
  }
  return blockStruct(c, frame, frame.bodyScope, node);
}

// The struct of the bindings of one scope, which 'this' and 'NAME.this' name: the fields are the bindings, and the members are
// the functions declared there. In a function that returns its own name, every such struct is the one the function has.
function blockStruct(c: Checker, frame: FnFrame, index: number, node: Expr): Result<Typed, ProjectError> {
  const fields: StructField[] = [];
  for (const [name, binding] of c.scopes[index] ?? []) {
    if (binding.type !== undefined && holdsReference(binding.type)) {
      return typeError(`binding ${JSON.stringify(name)} is a reference, which 'this' cannot hold`, "A struct field cannot hold a reference, since the struct could outlive the reference's target.", "Remove the reference binding from the block, or read it with this.NAME.");
    }
    fields.push({ name, type: binding.type ?? "I32", mutable: false });
  }
  // The functions declared in the block are the struct's members, so 'value.NAME(args)' can call them.
  const members = [...(c.fnScopes[index] ?? new Map<string, FnSig>()).entries()].map(([name, sig]) => ({ name, sig }));
  // A struct keeps copies of its block's values, so a member may read the block but not write outside itself.
  const writer = members.find((member) => member.sig.writesOuter !== undefined);
  if (writer !== undefined) {
    return typeError(
      `the function ${JSON.stringify(writer.name)} writes a binding outside itself, so it cannot be a member of a struct`,
      "A struct keeps copies of its block's values, so a member that writes outside itself would change state the struct does not show.",
      "Remove the assignment from the function, or keep the value in a binding of the function itself.",
    );
  }
  if (!frame.namesItself) {
    const type: StructType = { struct: frame.name, fields, members };
    c.types.set(node, type);
    return ok(type);
  }
  // A function that returns its own name has one struct, so each 'this' in its body must have the first one's fields.
  if (frame.struct === undefined) {
    frame.struct = { struct: frame.name, fields, members };
  } else if (!sameFields(frame.struct.fields, fields) || !sameMembers(frame.struct.members, members)) {
    return typeError(
      `'this' in ${JSON.stringify(frame.name)} has different fields or functions from an earlier 'this' in the same function`,
      "A function that returns its own name returns one struct, so every 'this' in its body builds the same fields and functions.",
      "Give each 'this' in the body the same bindings and functions in its block.",
    );
  }
  c.types.set(node, frame.struct);
  return ok(frame.struct);
}

// Whether two lists of members have the same names and signatures, in the same order.
function sameMembers(a: readonly StructMember[], b: readonly StructMember[]): boolean {
  return a.length === b.length && a.every((member, index) => {
    const other = b[index];
    return other !== undefined && member.name === other.name && sameSig(member.sig, other.sig);
  });
}

// Whether two signatures have the same parameter types and, where both are known, the same return type. A return type that
// is not yet known, because the body is still being checked, agrees with any.
function sameSig(a: FnSig, b: FnSig): boolean {
  const sameParams = a.params.length === b.params.length && a.params.every((ty, index) => {
    const other = b.params[index];
    return other !== undefined && sameTy(ty, other);
  });
  if (!sameParams) return false;
  if (a.returnType === undefined || b.returnType === undefined) return true;
  return sameTy(a.returnType, b.returnType);
}

// Whether two lists of struct fields have the same names and types, in the same order.
function sameFields(a: readonly StructField[], b: readonly StructField[]): boolean {
  return a.length === b.length && a.every((field, index) => {
    const other = b[index];
    return other !== undefined && field.name === other.name && sameTy(field.type, other.type);
  });
}

// A variable read must name a binding in scope, so an unknown name is reported before the program runs.
function checkVariable(c: Checker, name: string): Result<Typed, ProjectError> {
  if (lookupBinding(c, name) === undefined) {
    return err(unknownName(name, "typecheck.ts: checkVariable", { isFunction: lookupFn(c, name) !== undefined, declare: "let" }));
  }
  return ok(lookup(c, name));
}

// Records the type of a node whose value the evaluator checks at run time, when that type is known.
function checkRecorded(c: Checker, node: Expr, result: Result<Typed, ProjectError>): Result<Typed, ProjectError> {
  if (!result.ok || result.value === undefined) return result;
  c.types.set(node, result.value);
  return result;
}

function checkDereference(c: Checker, name: string): Result<Typed, ProjectError> {
  const pointer = lookup(c, name);
  return ok(pointer !== undefined && isRefType(pointer) ? pointer.target : undefined);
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

// The branches of an if are joined: they must share one type, and an untyped branch adopts the other's type.
function checkIfExpr(c: Checker, condition: Expr, thenNode: Expr, otherwise: Expr): Result<Typed, ProjectError> {
  const checked = checkExprs(c, [condition]);
  if (!checked.ok) return checked;
  const thenType = checkExpr(c, thenNode);
  if (!thenType.ok) return thenType;
  const elseType = checkExpr(c, otherwise);
  if (!elseType.ok) return elseType;
  return joinBranches(
    [
      { node: thenNode, type: thenType.value },
      { node: otherwise, type: elseType.value },
    ],
    "branches of 'if'",
  );
}

// A case pattern must fit the subject's type when that type is known; each case body is checked.
function checkMatch(c: Checker, subjectNode: Expr, cases: readonly MatchCase[]): Result<Typed, ProjectError> {
  const subject = checkExpr(c, subjectNode);
  if (!subject.ok) return subject;
  const bodies: Branch[] = [];
  for (const branch of cases) {
    if (branch.pattern !== "_" && typeof branch.pattern !== "boolean") {
      const fits = checkValueFits(branch.pattern, typeof subject.value === "string" ? subject.value : undefined, "typecheck.ts: checkExpr");
      if (!fits.ok) return fits;
    }
    const body = checkExpr(c, branch.body);
    if (!body.ok) return body;
    bodies.push({ node: branch.body, type: body.value });
  }
  return joinBranches(bodies, "cases of 'match'");
}

// A loop's type is the join of its breaks. Each loop collects its own breaks, so a nested loop does not take them.
function checkLoopExpr(c: Checker, body: LoopBody): Result<Typed, ProjectError> {
  c.loops.push([]);
  const checked = checkLoopBody(c, body);
  const breaks = c.loops.pop() ?? [];
  if (!checked.ok) return checked;
  return joinBranches(breaks, "breaks of 'loop'");
}
