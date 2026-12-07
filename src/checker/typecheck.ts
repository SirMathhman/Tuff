import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type {
  AssignNode,
  AstNode,
  BinaryNode,
  CompoundAssignNode,
  DerefAssignNode,
  DerefNode,
  IfNode,
  MatchArmNode,
  MatchNode,
  PatternNode,
  ProgramNode,
  RefNode,
  Sequence,
  StatementNode,
  VariableDeclNode,
  WhileNode,
} from "../parser/ast.ts";
import { createContext, emit, link, lookup, newBlock, newLocal } from "./context.ts";
import type { CheckContext, VariableInfo } from "./context.ts";
import type { FlowGraph, Place } from "./ir.ts";
import { BOOL, NUMBER, sameType, typeName, UNIT, type Type } from "./types.ts";

/** The outcome of checking a value. */
interface Value {
  /** The static type. */
  type: Type;
  /** The temporary holding the value, present only for references. */
  temp?: number;
}

/** The outcome of checking a variable or dereference path. */
interface PlaceValue {
  /** The location named. */
  place: Place;
  /** The type stored there. */
  type: Type;
  /** Whether the location may be written through this path. */
  writable: boolean;
}

/** A checked value or a diagnostic. */
type Checked = Result<Value, Diagnostic>;

/**
 * Builds a type-error result.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @param span - Where it is.
 * @returns A failed result.
 */
function fail(what: string, why: string, fix: string, span: SourceSpan): Result<never, Diagnostic> {
  return Err(diagnostic(what, why, fix, span));
}

/**
 * Checks that a node has the required type.
 * @param context - The checking context.
 * @param node - The node to check.
 * @param expected - The required type.
 * @param role - What the node is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
function expectType(context: CheckContext, node: AstNode, expected: Type, role: string): Checked {
  const value = checkNode(context, node);
  if (!value.ok || sameType(value.value.type, expected)) return value;
  return fail(
    `${role} has type ${typeName(value.value.type)}`,
    `it must be ${typeName(expected)}`,
    `use a ${typeName(expected)} expression`,
    node.span,
  );
}

/**
 * Checks a variable or dereference path without reading it.
 * @param context - The checking context.
 * @param node - The path expression.
 * @returns The place or a diagnostic.
 */
function checkPlace(context: CheckContext, node: AstNode): Result<PlaceValue, Diagnostic> {
  if (node.kind === "variableRef") {
    const found = lookup(context, node.name, node.span);
    if (!found.ok) return found;
    const { local, type, mutable } = found.value;
    return Ok({ place: { local, derefs: 0 }, type, writable: mutable });
  }
  if (node.kind !== "deref") {
    const value = checkNode(context, node);
    if (!value.ok) return value;
    const local = value.value.temp ?? newLocal(context);
    return Ok({ place: { local, derefs: 0 }, type: value.value.type, writable: false });
  }

  if (!depthEnter(context.budget)) return tooDeep(node.span);
  const operand = checkPlace(context, node.operand);
  depthExit(context.budget);
  if (!operand.ok) return operand;
  const { type, place, writable } = operand.value;
  if (type.kind !== "ref") {
    return fail(
      "Cannot dereference a non-reference value",
      `the operand of '*' has type ${typeName(type)}`,
      "remove the '*' or take a reference with '&' first",
      node.span,
    );
  }
  return Ok({
    place: { local: place.local, derefs: place.derefs + 1 },
    type: type.inner,
    writable: type.mutable && (node.operand.kind !== "deref" || writable),
  });
}

/**
 * Reads a place by value. Shared references copy; '&mut' references move.
 * @param context - The checking context.
 * @param node - The path expression.
 * @returns The value or a diagnostic.
 */
function checkRead(context: CheckContext, node: AstNode): Checked {
  const found = checkPlace(context, node);
  if (!found.ok) return found;
  const { place, type } = found.value;
  const { span } = node;
  if (type.kind !== "ref") {
    emit(context, { kind: "access", place, write: false, span });
    return Ok({ type });
  }
  if (type.mutable && place.derefs > 0) {
    return fail(
      "Cannot move a '&mut' reference out through a dereference",
      "it would leave two mutable references to the same variable",
      "use it in place, for example '**r', instead of copying it out",
      span,
    );
  }
  const temp = newLocal(context);
  emit(context, { kind: "load", dst: temp, src: place, move: type.mutable, span });
  return Ok({ type, temp });
}

/**
 * Checks a comparison operand, which is inspected without being moved.
 * @param context - The checking context.
 * @param node - The operand.
 * @returns The value or a diagnostic.
 */
function checkOperand(context: CheckContext, node: AstNode): Checked {
  if (node.kind !== "variableRef" && node.kind !== "deref") return checkNode(context, node);
  const found = checkPlace(context, node);
  if (!found.ok) return found;
  const { place, type } = found.value;
  const { span } = node;
  if (type.kind !== "ref") {
    emit(context, { kind: "access", place, write: false, span });
    return Ok({ type });
  }
  const temp = newLocal(context);
  emit(context, { kind: "load", dst: temp, src: place, move: false, span });
  return Ok({ type, temp });
}

/**
 * Checks a binary expression.
 * @param context - The checking context.
 * @param node - The binary node.
 * @returns The value or a diagnostic.
 */
function checkBinary(context: CheckContext, node: BinaryNode): Checked {
  const { operator, span } = node;
  if (["+", "-", "*", "/", "%"].includes(operator)) {
    const left = expectType(context, node.left, NUMBER, `Left operand of '${operator}'`);
    if (!left.ok) return left;
    const right = expectType(context, node.right, NUMBER, `Right operand of '${operator}'`);
    return right.ok ? Ok({ type: NUMBER }) : right;
  }

  const left = checkOperand(context, node.left);
  if (!left.ok) return left;
  const right = checkOperand(context, node.right);
  if (!right.ok) return right;
  const a = left.value.type;
  const b = right.value.type;
  const equality = operator === "==" || operator === "!=";
  const comparable = equality
    ? a.kind !== "unit" &&
      (a.kind === "ref" && b.kind === "ref" ? sameType(a.inner, b.inner) : sameType(a, b))
    : a.kind === "number" && b.kind === "number";
  if (!comparable) {
    return fail(
      `Cannot compare ${typeName(a)} with ${typeName(b)} using '${operator}'`,
      equality ? "both sides must have the same type" : "ordering requires two numbers",
      "change one side so the types are compatible",
      span,
    );
  }
  for (const { temp } of [left.value, right.value]) {
    if (temp !== undefined) {
      emit(context, { kind: "access", place: { local: temp, derefs: 0 }, write: false, span });
    }
  }
  return Ok({ type: BOOL });
}

/**
 * Counts the reference levels of a type.
 * @param type - The type.
 * @returns The number of '&'s.
 */
function refDepth(type: Type): number {
  let depth = 0;
  for (let t = type; t.kind === "ref"; t = t.inner) depth++;
  return depth;
}

/**
 * Checks a reference-taking expression.
 * @param context - The checking context.
 * @param node - The reference node.
 * @returns The value or a diagnostic.
 */
function checkRef(context: CheckContext, node: RefNode): Checked {
  const found = lookup(context, node.name, node.span);
  if (!found.ok) return found;
  const { local, type, mutable } = found.value;
  if (node.mutable && !mutable) {
    return fail(
      `Cannot create mutable reference to immutable variable '${node.name}'`,
      "it was declared without 'mut'",
      `declare it as 'let mut ${node.name}' or use '&${node.name}'`,
      node.span,
    );
  }
  if (refDepth(type) >= MAX_DEPTH) {
    return fail(
      `Reference type nested too deeply (max ${MAX_DEPTH})`,
      `'&${node.name}' would add another level of reference`,
      "reference the underlying variable instead",
      node.span,
    );
  }
  const temp = newLocal(context);
  const { span } = node;
  emit(context, { kind: "borrow", dst: temp, target: local, mutable: node.mutable, span });
  return Ok({ type: { kind: "ref", mutable: node.mutable, inner: type }, temp });
}

/**
 * Checks one branch of an if and copies a reference result into a shared temporary.
 * @param context - The checking context.
 * @param node - The branch.
 * @param from - The block that jumps to the branch.
 * @param result - The temporary receiving a reference result.
 * @returns The branch value and the block it ends in.
 */
function checkArm(
  context: CheckContext,
  node: StatementNode | undefined,
  from: number,
  result: number,
): Result<ArmValue, Diagnostic> {
  context.current = newBlock(context);
  link(context, from, context.current);
  const value = node ? checkNode(context, node) : Ok({ type: UNIT } as Value);
  if (!value.ok) return value;
  const { temp, type } = value.value;
  if (node && temp !== undefined) {
    const dest = { local: result, derefs: 0 };
    emit(context, { kind: "store", dest, src: temp, span: node.span });
  }
  return Ok({ type, end: context.current });
}

/** The outcome of checking an if branch. */
interface ArmValue {
  /** The branch type. */
  type: Type;
  /** The block in which the branch finishes. */
  end: number;
}

/**
 * Checks an if construct.
 * @param context - The checking context.
 * @param node - The if node.
 * @returns The value or a diagnostic.
 */
function checkIf(context: CheckContext, node: IfNode): Checked {
  const condition = expectType(context, node.condition, BOOL, "If condition");
  if (!condition.ok) return condition;
  const from = context.current;
  const result = newLocal(context);
  const then = checkArm(context, node.consequent, from, result);
  if (!then.ok) return then;
  const other = checkArm(context, node.alternate, from, result);
  if (!other.ok) return other;

  context.current = newBlock(context);
  link(context, then.value.end, context.current);
  link(context, other.value.end, context.current);

  if (node.alternate === undefined) return Ok({ type: UNIT });
  const { type } = then.value;
  if (!sameType(type, other.value.type)) {
    return fail(
      `If branches have types ${typeName(type)} and ${typeName(other.value.type)}`,
      "both branches of an if with 'else' must have the same type",
      "make the branches end in values of one type, or end both with ';'",
      node.span,
    );
  }
  return Ok(type.kind === "ref" ? { type, temp: result } : { type });
}

/**
 * The static type a pattern matches against, or null for the wildcard.
 * @param pattern - The pattern.
 * @returns 'number', 'bool', or null when the pattern is '_'.
 */
function patternType(pattern: PatternNode): "number" | "bool" | null {
  if (pattern.kind === "wildcardPattern") return null;
  return typeof pattern.value === "boolean" ? "bool" : "number";
}

/**
 * Checks that a pattern's literal type agrees with the scrutinee type.
 * @param arm - The arm whose pattern is checked.
 * @param scrutinee - The scrutinee's type.
 * @returns A diagnostic when the pattern cannot match the scrutinee.
 */
function checkPatternType(arm: MatchArmNode, scrutinee: Type): Result<void, Diagnostic> {
  const expected = patternType(arm.pattern);
  if (expected === null) return Ok(undefined);
  if (scrutinee.kind === "ref") {
    return fail(
      "Match pattern does not apply to a reference",
      `the scrutinee has type ${typeName(scrutinee)}, but patterns match numbers and booleans`,
      "match on a number or boolean expression",
      arm.span,
    );
  }
  if (scrutinee.kind !== expected) {
    return fail(
      `Match pattern has type ${expected}`,
      `the scrutinee has type ${typeName(scrutinee)}`,
      `use a ${typeName({ kind: expected })} pattern or '_'`,
      arm.span,
    );
  }
  return Ok(undefined);
}

/**
 * Checks whether a set of patterns covers every value of the scrutinee type.
 * Only a '_' wildcard makes a match exhaustive; literal patterns never do.
 * @param arms - The match arms.
 * @returns True when some arm is the wildcard.
 */
function isExhaustive(arms: MatchArmNode[]): boolean {
  return arms.some((arm) => arm.pattern.kind === "wildcardPattern");
}

/**
 * Checks a match expression: the scrutinee, each arm's pattern and body, the
 * shared result type, and exhaustiveness. A reference result is copied into a
 * shared temporary so borrow checking sees it live past the match, exactly as
 * an if-else does.
 * @param context - The checking context.
 * @param node - The match node.
 * @returns The value or a diagnostic.
 */
function checkMatch(context: CheckContext, node: MatchNode): Checked {
  const scrutinee = checkNode(context, node.scrutinee);
  if (!scrutinee.ok) return scrutinee;
  const scrutineeType = scrutinee.value.type;

  const result = newLocal(context);
  let resultType: Type | undefined;
  for (const arm of node.arms) {
    const patternCheck = checkPatternType(arm, scrutineeType);
    if (!patternCheck.ok) return patternCheck;
    const body = checkNode(context, arm.body);
    if (!body.ok) return body;
    const { temp, type } = body.value;
    if (temp !== undefined) {
      emit(context, {
        kind: "store",
        dest: { local: result, derefs: 0 },
        src: temp,
        span: arm.span,
      });
    }
    if (resultType === undefined) {
      resultType = type;
    } else if (!sameType(resultType, type)) {
      return fail(
        `Match arms have types ${typeName(resultType)} and ${typeName(type)}`,
        "every arm of a match must produce the same type",
        "make each arm end in a value of one type",
        arm.span,
      );
    }
  }

  if (!isExhaustive(node.arms)) {
    return fail(
      "Match is not exhaustive",
      "no arm is guaranteed to match, so add a '_' wildcard arm",
      "add 'case _ => ...;' as the final arm",
      node.span,
    );
  }
  return resultType!.kind === "ref"
    ? Ok({ type: resultType!, temp: result })
    : Ok({ type: resultType! });
}

/**
 * Checks a while loop.
 * @param context - The checking context.
 * @param node - The while node.
 * @returns The value or a diagnostic.
 */
function checkWhile(context: CheckContext, node: WhileNode): Checked {
  const head = newBlock(context);
  link(context, context.current, head);
  context.current = head;
  const condition = expectType(context, node.condition, BOOL, "While condition");
  if (!condition.ok) return condition;
  const test = context.current;

  context.current = newBlock(context);
  link(context, test, context.current);
  const body = checkNode(context, node.body);
  if (!body.ok) return body;
  link(context, context.current, head);

  context.current = newBlock(context);
  link(context, test, context.current);
  return Ok({ type: UNIT });
}

/**
 * Checks the statements of a program or block in a new scope.
 * @param context - The checking context.
 * @param node - The sequence.
 * @returns The value of the tail expression, or no value.
 */
function checkSequence(context: CheckContext, node: Sequence): Checked {
  const parent = context.scope;
  context.scope = { names: new Map(), locals: [], parent };
  let result: Value = { type: UNIT };
  for (const [index, statement] of node.body.entries()) {
    const value = checkNode(context, statement);
    if (!value.ok) return value;
    if (node.hasTail && index === node.body.length - 1) result = value.value;
  }
  for (const local of context.scope.locals.reverse()) {
    emit(context, { kind: "drop", local, span: node.span });
  }
  context.scope = parent;
  return Ok(result);
}

/**
 * Checks a variable declaration. Redeclaring a name shadows it.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @returns No value, or a diagnostic.
 */
function checkDeclaration(context: CheckContext, node: VariableDeclNode): Checked {
  const init = checkNode(context, node.init);
  if (!init.ok) return init;
  const { type, temp } = init.value;
  if (type.kind === "unit") {
    return fail(
      `Variable '${node.name}' is initialized with no value`,
      "a block or if used as a value must end in an expression without ';'",
      "remove the ';' after the final expression",
      node.init.span,
    );
  }
  const local = newLocal(context, node.name);
  context.scope.names.set(node.name, { local, type, mutable: node.mutable });
  context.scope.locals.push(local);
  emit(context, { kind: "store", dest: { local, derefs: 0 }, src: temp, span: node.span });
  return Ok({ type: UNIT });
}

/**
 * Finds a directly assigned variable and checks that it is mutable.
 * @param context - The checking context.
 * @param name - The variable name.
 * @param span - The assignment.
 * @returns The variable or a diagnostic.
 */
function mutableTarget(
  context: CheckContext,
  name: string,
  span: SourceSpan,
): Result<VariableInfo, Diagnostic> {
  const found = lookup(context, name, span);
  if (!found.ok || found.value.mutable) return found;
  return fail(
    `Cannot assign to immutable variable '${name}'`,
    "it was declared without 'mut'",
    `declare it as 'let mut ${name}'`,
    span,
  );
}

/**
 * Checks a direct assignment.
 * @param context - The checking context.
 * @param node - The assignment node.
 * @returns No value, or a diagnostic.
 */
function checkAssign(context: CheckContext, node: AssignNode): Checked {
  const target = mutableTarget(context, node.name, node.span);
  if (!target.ok) return target;
  const { local, type } = target.value;
  const value = expectType(context, node.value, type, `Value assigned to '${node.name}'`);
  if (!value.ok) return value;
  const dest = { local, derefs: 0 };
  emit(context, { kind: "store", dest, src: value.value.temp, span: node.span });
  return Ok({ type: UNIT });
}

/**
 * Finds a place reached through references and checks that it may be written.
 * @param context - The checking context.
 * @param node - The dereference.
 * @returns The place or a diagnostic.
 */
function writableDeref(context: CheckContext, node: DerefNode): Result<PlaceValue, Diagnostic> {
  const target = checkPlace(context, node);
  if (!target.ok || target.value.writable) return target;
  return fail(
    "Cannot assign through an immutable reference",
    "every reference on the path must be '&mut'",
    "create the reference with '&mut'",
    node.span,
  );
}

/**
 * Checks a compound assignment to a variable or through a reference.
 * @param context - The checking context.
 * @param node - The compound assignment.
 * @returns No value, or a diagnostic.
 */
function checkCompoundAssign(context: CheckContext, node: CompoundAssignNode): Checked {
  const { target, span } = node;
  if (target.kind === "variableRef") {
    const variable = mutableTarget(context, target.name, span);
    if (!variable.ok) return variable;
  }
  const value = expectType(context, node.value, NUMBER, `Right side of '${node.operator}='`);
  if (!value.ok) return value;
  const found =
    target.kind === "deref" ? writableDeref(context, target) : checkPlace(context, target);
  if (!found.ok) return found;
  const { place, type } = found.value;
  if (type.kind !== "number") {
    return fail(
      "Compound assignment requires numeric operands",
      `the target has type ${typeName(type)}`,
      "use it only on numbers",
      target.span,
    );
  }
  emit(context, { kind: "access", place, write: true, span });
  return Ok({ type: UNIT });
}

/**
 * Checks a write through a reference.
 * @param context - The checking context.
 * @param node - The dereference assignment.
 * @returns No value, or a diagnostic.
 */
function checkDerefAssign(context: CheckContext, node: DerefAssignNode): Checked {
  const value = checkNode(context, node.value);
  if (!value.ok) return value;
  const target = writableDeref(context, node.target);
  if (!target.ok) return target;
  const { place, type } = target.value;
  if (!sameType(type, value.value.type)) {
    return fail(
      `Cannot store ${typeName(value.value.type)} through a reference to ${typeName(type)}`,
      "a variable's type never changes",
      `assign a ${typeName(type)} value`,
      node.value.span,
    );
  }
  emit(context, { kind: "store", dest: place, src: value.value.temp, span: node.span });
  return Ok({ type: UNIT });
}

/**
 * Builds the nesting-limit diagnostic.
 * @param span - Where the limit was exceeded.
 * @returns A failed result.
 */
function tooDeep(span: SourceSpan): Result<never, Diagnostic> {
  return fail(
    `Expression nesting too deep (max ${MAX_DEPTH})`,
    "deeper trees could overflow the interpreter's stack",
    "split the expression using 'let' bindings",
    span,
  );
}

/**
 * Dispatches type checking for any statement or expression.
 * @param context - The checking context.
 * @param node - The node to check.
 * @returns The value or a diagnostic.
 */
function dispatch(context: CheckContext, node: StatementNode): Checked {
  switch (node.kind) {
    case "literal":
      if (Number.isSafeInteger(node.value)) return Ok({ type: NUMBER });
      return fail(
        "Integer literal out of range",
        `its magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
        "use a smaller number",
        node.span,
      );
    case "booleanLiteral":
      return Ok({ type: BOOL });
    case "unary": {
      const operand = expectType(context, node.operand, NUMBER, "Cannot negate: operand");
      return operand.ok ? Ok({ type: NUMBER }) : operand;
    }
    case "binary":
      return checkBinary(context, node);
    case "variableRef":
    case "deref":
      return checkRead(context, node);
    case "ref":
      return checkRef(context, node);
    case "if":
      return checkIf(context, node);
    case "match":
      return checkMatch(context, node);
    case "while":
      return checkWhile(context, node);
    case "block":
      return checkSequence(context, node);
    case "variableDecl":
      return checkDeclaration(context, node);
    case "assign":
      return checkAssign(context, node);
    case "compoundAssign":
      return checkCompoundAssign(context, node);
    case "derefAssign":
      return checkDerefAssign(context, node);
  }
}

/**
 * Checks a node while enforcing the nesting limit.
 * @param context - The checking context.
 * @param node - The node to check.
 * @returns The value or a diagnostic.
 */
function checkNode(context: CheckContext, node: StatementNode): Checked {
  if (!depthEnter(context.budget)) {
    depthExit(context.budget);
    return tooDeep(node.span);
  }
  const result = dispatch(context, node);
  depthExit(context.budget);
  return result;
}

/**
 * Type checks a program and lowers it to a flow graph for borrow checking.
 * @param program - The parsed program.
 * @param budget - Depth budget for tracking recursion.
 * @returns The flow graph or the first type error.
 */
export function typecheck(
  program: ProgramNode,
  budget: DepthBudget,
): Result<FlowGraph, Diagnostic> {
  const context = createContext(budget);
  const result = checkSequence(context, program);
  if (!result.ok) return result;
  if (result.value.type.kind === "ref") {
    return fail(
      "Expected a numeric value, got a reference",
      "a program's result is its exit code",
      "dereference it with '*'",
      program.body.at(-1)!.span,
    );
  }
  return Ok(context.graph);
}
