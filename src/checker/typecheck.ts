import { Ok, type Result } from "../result.ts";
import type { Diagnostic, SourceSpan } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, type DepthBudget } from "../depth.ts";
import type {
  ArrayLiteralNode,
  AssignNode,
  AstNode,
  BinaryNode,
  BlockNode,
  BreakNode,
  CompoundAssignNode,
  ContinueNode,
  DerefAssignNode,
  DerefNode,
  FieldAccessNode,
  FieldAssignNode,
  FunctionDeclNode,
  IndexAssignNode,
  IndexNode,
  ProgramNode,
  RefNode,
  Sequence,
  StatementNode,
  StructDeclNode,
  StructLiteralNode,
  VariableDeclNode,
  VariableRefNode,
  WhileNode,
} from "../parser/ast.ts";
import { createContext, emit, link, lookup, newBlock, newLocal } from "./core/context.ts";
import type { CheckContext } from "./core/context.ts";
import type { CheckedProgram } from "./core/ir.ts";
import {
  BOOL,
  hasInferred,
  NUMBER,
  isNumeric,
  sameType,
  typeName,
  UNIT,
  type Type,
} from "./core/types.ts";
import { checkMatch } from "./expressions/match.ts";
import { checkIf } from "./expressions/branches.ts";
import { checkAssign, checkCompoundAssign, checkDerefAssign } from "./expressions/assignments.ts";
import { checkRef } from "./expressions/references.ts";
import { checkIsType } from "./expressions/is-types.ts";
import { checkCall, collectFunctions, lowerFunction } from "./declarations/functions.ts";
import { inferReturnTypes } from "./declarations/infer.ts";
import {
  checkArrayInitializer,
  checkArrayLiteral,
  checkIndexAssign,
  checkIndexRead,
} from "./expressions/arrays.ts";
import {
  checkFieldAssign,
  checkFieldRead,
  checkStructLiteral,
  collectStructs,
  resolveAnnotationType,
} from "./declarations/structs.ts";
import {
  deferInference,
  fail,
  failCoded,
  type Checked,
  type PlaceValue,
  type RefOrigin,
  type Value,
} from "./core/shared.ts";
import {
  ARITHMETIC_OPERATORS,
  adoptable,
  checkAdopted,
  checkAssigned,
  checkBinaryPair,
  checkLiteral,
  checkNegation,
  collectDemands,
  incompatibleWidths,
  type LiteralCore,
} from "./expressions/literals.ts";

/** The core checker callbacks handed to the literal and array machinery. */
const literalCore: LiteralCore = { checkNode, expectType, checkPlace, tooDeep };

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
  // A placeholder value adopts the demanded concrete shape, letting the
  // surrounding structure decide; an inferred expectation defers to a later round.
  if (context.inferring && hasInferred(value.value.type))
    return Ok({ ...value.value, type: expected });
  if (context.inferring && hasInferred(expected)) return deferInference();
  return failCoded(
    "type.mismatch",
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
    const { local, type, mutable, origin } = found.value;
    return Ok({
      place: { local, derefs: 0 },
      type,
      writable: mutable,
      ...(origin === undefined ? {} : { origin }),
    });
  }
  if (node.kind !== "deref") {
    const value = checkNode(context, node);
    if (!value.ok) return value;
    const local = value.value.temp ?? newLocal(context);
    return Ok({
      place: { local, derefs: 0 },
      type: value.value.type,
      writable: false,
      ...(value.value.origin === undefined ? {} : { origin: value.value.origin }),
    });
  }

  if (!depthEnter(context.budget)) return tooDeep(node.span, context.budget.max);
  const operand = checkPlace(context, node.operand);
  depthExit(context.budget);
  if (!operand.ok) return operand;
  const { type, place, writable, origin } = operand.value;
  if (type.kind !== "ref") {
    // Dereferencing a placeholder defers until inference pins the operand.
    if (context.inferring && hasInferred(type)) return deferInference();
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
    ...(origin === undefined ? {} : { origin }),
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
  const { place, type, origin } = found.value;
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
  return Ok({ type, temp, ...(origin === undefined ? {} : { origin }) });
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
 * Builds the rejection for comparing a composite shape that has no ordering
 * or identity, when either side is an array or a struct.
 * @param a - The left operand's static type.
 * @param b - The right operand's static type.
 * @param operator - The comparison operator as written.
 * @param span - Where the comparison is written.
 * @returns A failed result, or undefined when neither side is composite.
 */
function unsupportedCompare(
  a: Type,
  b: Type,
  operator: string,
  span: SourceSpan,
): Result<never, Diagnostic> | undefined {
  if (a.kind === "array" || b.kind === "array") {
    return failCoded(
      "type.arrayUnsupported",
      `Cannot compare ${typeName(a)} with ${typeName(b)} using '${operator}'`,
      "comparisons are defined on scalars and references; an array has no ordering or identity",
      "compare individual elements instead, like 'xs[0] < ys[0]'",
      span,
    );
  }
  if (a.kind === "struct" || b.kind === "struct") {
    return failCoded(
      "type.structUnsupported",
      `Cannot compare ${typeName(a)} with ${typeName(b)} using '${operator}'`,
      "comparisons are defined on scalars and references; a struct value has no ordering or identity",
      "compare individual fields instead, like 'pt.x == other.x'",
      span,
    );
  }
  return undefined;
}

/**
 * Checks a binary expression. Arithmetic operands share one numeric type: an
 * explicit width from any operand is adopted by unsuffixed literals anywhere
 * in the operation. Comparisons inspect their operands without moving them.
 * @param context - The checking context.
 * @param node - The binary node.
 * @returns The value or a diagnostic.
 */
function checkBinary(context: CheckContext, node: BinaryNode): Checked {
  const { operator, span } = node;
  const [first, second] = collectDemands(context, [node.left, node.right]);
  if (first !== undefined && second !== undefined) return incompatibleWidths(first, second, span);

  if (ARITHMETIC_OPERATORS.includes(operator)) {
    return checkBinaryPair(literalCore, context, node, first ?? NUMBER);
  }

  const checkSide = (side: AstNode): Checked =>
    first !== undefined && adoptable(side)
      ? checkAdopted(literalCore, context, side, first, `Operand of '${operator}'`)
      : checkOperand(context, side);
  const left = checkSide(node.left);
  if (!left.ok) return left;
  const right = checkSide(node.right);
  if (!right.ok) return right;
  const a = left.value.type;
  const b = right.value.type;
  const rejected = unsupportedCompare(a, b, operator, span);
  if (rejected !== undefined) return rejected;
  const equality = operator === "==" || operator === "!=";
  const comparable = equality
    ? a.kind !== "unit" &&
      (a.kind === "ref" && b.kind === "ref" ? sameType(a.inner, b.inner) : sameType(a, b))
    : isNumeric(a) && isNumeric(b) && sameType(a, b);
  if (!comparable) {
    return fail(
      `Cannot compare ${typeName(a)} with ${typeName(b)} using '${operator}'`,
      equality
        ? "both sides must have the same type"
        : "ordering requires two operands of one numeric type",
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
  // The loop's jump targets exist before the body is checked, so a 'break' or
  // 'continue' inside the body can link directly to where control resumes.
  const exit = newBlock(context);
  context.loops.push({ exit, next: head });
  const body = checkNode(context, node.body);
  context.loops.pop();
  if (!body.ok) return body;
  link(context, context.current, head);

  context.current = exit;
  link(context, test, context.current);
  return Ok({ type: UNIT });
}

/**
 * Checks a 'break' statement. It exits the innermost 'while' enclosing it in
 * the same body, so it links the current block to that loop's exit; outside
 * any loop, including across a function boundary, it is rejected, and a value
 * position rejects it because it produces no value.
 * @param context - The checking context.
 * @param node - The break node.
 * @returns No value, or a diagnostic.
 */
function checkBreak(context: CheckContext, node: BreakNode): Checked {
  const targets = context.loops.at(-1);
  if (targets === undefined) {
    return fail(
      "'break' used outside a loop",
      "break exits the innermost enclosing 'while', no while encloses this point, and a call boundary never carries a break outward",
      "move the 'break' inside a 'while' body, or remove it",
      node.span,
    );
  }
  if (context.valuePosition) {
    return failCoded(
      "type.valuePosition",
      "'break' used where a value is required",
      "break produces no value, and a position that must produce one cannot contain it",
      "produce a value in that position, or move the 'break' into statement position",
      node.span,
    );
  }
  link(context, context.current, targets.exit);
  // Code after the break never runs, so lowering continues in a fresh block
  // that no edge reaches.
  context.current = newBlock(context);
  return Ok({ type: UNIT });
}

/**
 * Checks a 'continue' statement. It skips to the next iteration of the
 * innermost 'while' enclosing it in the same body, so it links the current
 * block to that loop's condition re-test; outside any loop, including across
 * a function boundary, it is rejected, and a value position rejects it
 * because it produces no value.
 * @param context - The checking context.
 * @param node - The continue node.
 * @returns No value, or a diagnostic.
 */
function checkContinue(context: CheckContext, node: ContinueNode): Checked {
  const targets = context.loops.at(-1);
  if (targets === undefined) {
    return fail(
      "'continue' used outside a loop",
      "continue skips to the next iteration of the innermost enclosing 'while', no while encloses this point, and a call boundary never carries a continue outward",
      "move the 'continue' inside a 'while' body, or remove it",
      node.span,
    );
  }
  if (context.valuePosition) {
    return failCoded(
      "type.valuePosition",
      "'continue' used where a value is required",
      "continue produces no value, and a position that must produce one cannot contain it",
      "produce a value in that position, or move the 'continue' into statement position",
      node.span,
    );
  }
  link(context, context.current, targets.next);
  // Code after the continue never runs, so lowering continues in a fresh block
  // that no edge reaches.
  context.current = newBlock(context);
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
 * Checks a variable declaration. Redeclaring a name shadows it. An annotation
 * after ':' is the demanded type: unsuffixed literals and arithmetic adopt its
 * width, and every other initializer must have exactly that type.
 * @param context - The checking context.
 * @param node - The declaration node.
 * @returns No value, or a diagnostic.
 */
function checkDeclaration(context: CheckContext, node: VariableDeclNode): Checked {
  let target: Type | undefined;
  if (node.annotation !== undefined) {
    const resolved = resolveAnnotationType(context, node.annotation, node.span);
    if (!resolved.ok) return resolved;
    target = resolved.value;
  }
  const role = `Initializer of '${node.name}'`;
  const init =
    target === undefined
      ? checkNode(context, node.init)
      : target.kind === "array" && node.init.kind === "arrayLiteral"
        ? checkArrayInitializer(literalCore, context, node.init, target, role)
        : checkAssigned(literalCore, context, node.init, target, role);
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
  const origin: RefOrigin | undefined =
    type.kind === "ref"
      ? (init.value.origin ?? (context.fnDepth > 0 ? "local" : "caller"))
      : undefined;
  context.scope.names.set(node.name, {
    local,
    type,
    mutable: node.mutable,
    ...(origin === undefined ? {} : { origin }),
  });
  context.scope.locals.push(local);
  emit(context, { kind: "store", dest: { local, derefs: 0 }, src: temp, span: node.span });
  return Ok({ type: UNIT });
}

/**
 * Builds the nesting-limit diagnostic.
 * @param span - Where the limit was exceeded.
 * @param max - The limit the violated budget enforces.
 * @returns A failed result.
 */
function tooDeep(span: SourceSpan, max: number): Result<never, Diagnostic> {
  return fail(
    `Nesting too deep (max ${max})`,
    "deeper trees or longer call chains could overflow the interpreter's stack",
    "split the expression using 'let' bindings, or shorten the function call chain",
    span,
  );
}

/**
 * The expression kinds dispatched by checkValueExpression: every statement kind
 * that dispatch handles directly is excluded from this union.
 */
type ValueExpression = Exclude<
  StatementNode,
  | VariableDeclNode
  | FunctionDeclNode
  | StructDeclNode
  | AssignNode
  | CompoundAssignNode
  | DerefAssignNode
  | IndexAssignNode
  | FieldAssignNode
  | ArrayLiteralNode
  | StructLiteralNode
  | FieldAccessNode
  | IndexNode
  | VariableRefNode
  | RefNode
  | DerefNode
  | BlockNode
  | WhileNode
  | BreakNode
  | ContinueNode
>;

/**
 * Checks the value expressions dispatch routes here: literals and arithmetic
 * on one side, branches, tests, and calls on the other.
 * @param context - The checking context.
 * @param node - The value expression to check.
 * @returns The value or a diagnostic.
 */
function checkValueExpression(context: CheckContext, node: ValueExpression): Checked {
  switch (node.kind) {
    case "literal":
      return checkLiteral(node);
    case "booleanLiteral":
      return Ok({ type: BOOL });
    case "unary":
      return checkNegation(literalCore, context, node);
    case "binary":
      return checkBinary(context, node);
    case "if":
      return checkIf(context, node, literalCore);
    case "match":
      return checkMatch(context, node, checkNode);
    case "isType":
      return checkIsType(context, node, checkOperand);
    case "call":
      return checkCall(context, node, literalCore);
  }
}

/**
 * Dispatches type checking for any statement or expression.
 * @param context - The checking context.
 * @param node - The node to check.
 * @returns The value or a diagnostic.
 */
function dispatch(context: CheckContext, node: StatementNode): Checked {
  switch (node.kind) {
    case "variableRef":
    case "deref":
      return checkRead(context, node);
    case "ref":
      return checkRef(context, node);
    case "while":
      return checkWhile(context, node);
    case "break":
      return checkBreak(context, node);
    case "continue":
      return checkContinue(context, node);
    case "block":
      return checkSequence(context, node);
    case "variableDecl":
      return checkDeclaration(context, node);
    case "assign":
      return checkAssign(literalCore, context, node);
    case "compoundAssign":
      return checkCompoundAssign(literalCore, context, node);
    case "derefAssign":
      return checkDerefAssign(literalCore, context, node);
    case "indexAssign":
      return checkIndexAssign(literalCore, context, node);
    case "arrayLiteral":
      return checkArrayLiteral(literalCore, context, node);
    case "structLiteral":
      return checkStructLiteral(literalCore, context, node);
    case "fieldAccess":
      return checkFieldRead(literalCore, context, node);
    case "index":
      return checkIndexRead(literalCore, context, node);
    case "fieldAssign":
      return checkFieldAssign(literalCore, context, node);
    case "functionDecl":
      // Lowered into its own flow-graph region before checking begins.
      return Ok({ type: UNIT });
    case "structDecl":
      // Collected into the struct registry before checking begins.
      return Ok({ type: UNIT });
    default:
      return checkValueExpression(context, node);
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
    return tooDeep(node.span, context.budget.max);
  }
  const result = dispatch(context, node);
  depthExit(context.budget);
  return result;
}

/**
 * Type checks a program and lowers it to a flow graph for borrow checking,
 * together with the statically folded facts later stages consume. Function
 * bodies are collected and lowered into their own graph regions first, so
 * calls resolve in any order and recursion reuses the existing region.
 * @param program - The parsed program.
 * @param budget - Depth budget for tracking recursion.
 * @returns The checked program or the first type error.
 */
export function typecheck(
  program: ProgramNode,
  budget: DepthBudget,
): Result<CheckedProgram, Diagnostic> {
  const context = createContext(budget);
  const collected = collectFunctions(context, program);
  if (!collected.ok) return collected;
  const structs = collectStructs(context, program);
  if (!structs.ok) return structs;
  const inferred = inferReturnTypes([...context.functions.values()], literalCore, context.structs);
  if (!inferred.ok) return inferred;
  for (const sig of context.functions.values()) {
    const lowered = lowerFunction(context, sig, literalCore);
    if (!lowered.ok) return lowered;
  }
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
  if (result.value.type.kind === "array") {
    return failCoded(
      "type.arrayUnsupported",
      "Expected a numeric value, got an array",
      "a program's result is its exit code",
      "end the program with a number, like an element read 'xs[0]'",
      program.body.at(-1)!.span,
    );
  }
  if (result.value.type.kind === "struct") {
    return fail(
      "Expected a numeric value, got a struct",
      "a program's result is its exit code",
      "end the program with a number, like a field read 'pt.x'",
      program.body.at(-1)!.span,
    );
  }
  const functions = new Map<string, FunctionDeclNode>();
  for (const sig of context.functions.values()) functions.set(sig.node.name, sig.node);
  return Ok({ graph: context.graph, folded: context.folded, functions });
}
