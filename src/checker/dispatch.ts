import { Ok, type Result } from "../result.ts";

import { recordRange, rejectRefinedType, rejectUnrefined } from "./proofs/ranges.ts";
import { ARITHMETIC_OPERATORS, constantValue } from "./proofs/constants.ts";
import type { Diagnostic, SourceSpan } from "../diagnostic/diagnostic.ts";

import { depthEnter, depthExit } from "../depth.ts";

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
  RefNode,
  StatementNode,
  StructDeclNode,
  StructLiteralNode,
  TupleAccessNode,
  TupleAssignNode,
  TupleLiteralNode,
  VariableDeclNode,
  VariableRefNode,
  WhileNode,
} from "../parser/ast.ts";

import { emit, lookup, newLocal } from "./core/context.ts";

import type { CheckContext } from "./core/context.ts";
import {
  BOOL,
  CHAR,
  fnType,
  INFERRED,
  STRING_HANDLE,
  hasInferred,
  isComparablePair,
  isStringHandle,
  DEFAULT_INTEGER,
  sameType,
  typeName,
  UNIT,
  type Type,
} from "./core/types.ts";

import { checkMatch } from "./expressions/match.ts";

import { checkExpecting, checkIf } from "./expressions/branches.ts";

import { checkAssign, checkCompoundAssign, checkDerefAssign } from "./expressions/assignments.ts";

import { checkRef } from "./expressions/references.ts";

import { checkSequence, checkTransfer, checkWhile } from "./statements/flow.ts";

import { checkIsType } from "./expressions/is-types.ts";

import { checkCall } from "./declarations/functions.ts";
import {
  checkArrayInitializer,
  checkArrayLiteral,
  checkIndexAssign,
  checkIndexRead,
} from "./expressions/arrays.ts";

import {
  checkTupleAssign,
  checkTupleInitializer,
  checkTupleLiteral,
  checkTupleRead,
} from "./expressions/tuples.ts";

import {
  checkFieldAssign,
  checkFieldRead,
  checkStructLiteral,
  resolveAnnotationType,
} from "./declarations/structs.ts";

import {
  deferInference,
  fail,
  failCoded,
  type Checked,
  type PlaceValue,
  type RefOrigin,
} from "./core/shared.ts";

import {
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
export const literalCore: LiteralCore = {
  checkNode,
  expectType,
  checkPlace,
  tooDeep,
  checkExpecting: (context, node, width) => checkExpecting(literalCore, context, node, width),
};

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
  if (context.position.inferring && hasInferred(value.value.type))
    return Ok({ ...value.value, type: expected });
  if (context.position.inferring && hasInferred(expected)) return deferInference();
  return failCoded(
    "type.mismatch",
    `${role} has type ${typeName(value.value.type)}`,
    `it must be ${typeName(expected)}`,
    `use a ${typeName(expected)} expression`,
    node.span,
  );
}

/**
 * Types a bare function name used as a value: the function's own signature,
 * with an unpinned return still standing in as the placeholder. A variable of
 * the same name shadows the function, and a name that is neither resolves to
 * nothing here, so the caller reports the ordinary undefined-name error.
 * @param context - The checking context holding the function namespace.
 * @param name - The written name.
 * @param span - Where the name is written, for the shadowing lookup.
 * @returns The function value's checked record, or undefined when the name is
 * not an unshadowed function.
 */
function functionValue(context: CheckContext, name: string, span: SourceSpan): Checked | undefined {
  if (!context.declarations.functions.has(name) || lookup(context, name, span).ok) return undefined;
  const sig = context.declarations.functions.get(name)!;
  if (sig.node.params.some((param) => param.annotation.refinement)) {
    return failCoded(
      "type.refinement",
      `Function '${name}' cannot be used as a value`,
      "its parameters carry conditions, which a function type cannot express yet",
      `call '${name}' directly`,
      span,
    );
  }
  return Ok({ type: fnType(sig.paramTypes, sig.ret ?? INFERRED) });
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
  if (type.kind === "slice") {
    return fail(
      "Cannot dereference a slice",
      "a slice is already a view into the array's storage, so '*' has nothing to step through",
      "index the slice directly, like 's[0]'",
      node.span,
    );
  }
  if (type.kind !== "ref") {
    // Dereferencing a placeholder defers until inference pins the operand.
    if (context.position.inferring && hasInferred(type)) return deferInference();
    return fail(
      "Cannot dereference a non-reference value",
      `the operand of '*' has type ${typeName(type)}`,
      "remove the '*' or take a reference with '&' first",
      node.span,
    );
  }
  if (isStringHandle(type)) {
    return fail(
      "Cannot dereference a string handle",
      "a string value has no storage of its own, so '*' would have nothing to read through",
      "use the handle directly, or read '.length' from it",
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
  // A bare function name denotes the function itself as a value; it has no
  // storage, so no place is built and nothing reaches the flow graph.
  if (node.kind === "variableRef") {
    const value = functionValue(context, node.name, node.span);
    if (value !== undefined) return value;
  }
  const found = checkPlace(context, node);
  if (!found.ok) return found;
  const { place, type, origin } = found.value;
  const { span } = node;
  if (type.kind !== "ref" && type.kind !== "slice") {
    emit(context, { kind: "access", place, write: false, span });
    return Ok({ type });
  }
  if (type.mutable && place.derefs > 0) {
    if (type.kind === "ref") {
      return fail(
        "Cannot move a '&mut' reference out through a dereference",
        "it would leave two mutable references to the same variable",
        "use it in place, for example '**r', instead of copying it out",
        span,
      );
    }
    return fail(
      "Cannot move a mutable slice out through a dereference",
      "it would leave two mutable views of the same storage",
      "write through it in place, like 's[0] = 1', instead of copying it out",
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
  if (node.kind === "variableRef") {
    const value = functionValue(context, node.name, node.span);
    if (value !== undefined) return value;
  }
  if (node.kind !== "variableRef" && node.kind !== "deref") return checkNode(context, node);
  const found = checkPlace(context, node);
  if (!found.ok) return found;
  const { place, type } = found.value;
  const { span } = node;
  if (type.kind !== "ref" && type.kind !== "slice") {
    emit(context, { kind: "access", place, write: false, span });
    return Ok({ type });
  }
  const temp = newLocal(context);
  emit(context, { kind: "load", dst: temp, src: place, move: false, span });
  return Ok({ type, temp });
}

/**
 * Builds the rejection for comparing a composite shape that has no ordering
 * or identity, when either side is an array, a struct, or a tuple.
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
  if (a.kind === "tuple" || b.kind === "tuple") {
    return failCoded(
      "type.tupleUnsupported",
      `Cannot compare ${typeName(a)} with ${typeName(b)} using '${operator}'`,
      "comparisons are defined on scalars and references; a tuple has no ordering or identity",
      "compare individual elements instead, like 't.0 == other.0'",
      span,
    );
  }
  return undefined;
}

/**
 * Checks a binary expression. Arithmetic operands share one numeric type: an
 * explicit width from any operand is adopted by unsuffixed literals anywhere
 * in the operation, and constant pairs fold through checkBinaryPair's
 * zero-divisor and narrow-overflow checks. Comparisons inspect their operands
 * without moving them.
 * @param context - The checking context.
 * @param node - The binary node.
 * @returns The value or a diagnostic.
 */
function checkBinary(context: CheckContext, node: BinaryNode): Checked {
  const { operator, span } = node;
  const [first, second] = collectDemands(context, [node.left, node.right]);
  if (first !== undefined && second !== undefined) return incompatibleWidths(first, second, span);

  if (ARITHMETIC_OPERATORS.includes(operator)) {
    return checkBinaryPair(literalCore, context, node, first ?? DEFAULT_INTEGER);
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
  const comparable = isComparablePair(a, b, equality);
  if (!comparable) {
    return fail(
      `Cannot compare ${typeName(a)} with ${typeName(b)} using '${operator}'`,
      equality
        ? "both sides must have the same type"
        : "ordering requires two operands of one numeric or character type",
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
  } else if (node.init.kind === "arrayLiteral") {
    // The pre-pass recorded a later annotated declaration reading through this
    // array, so the literal adopts the demanded element width like an
    // annotation would; its length still comes from the element count.
    const demanded = context.declarations.arrayDemands.get(node.init);
    if (demanded !== undefined) {
      target = { kind: "array", element: demanded, length: node.init.elements.length };
    }
  }
  const role = `Initializer of '${node.name}'`;
  const init =
    target === undefined
      ? checkNode(context, node.init)
      : target.kind === "array" && node.init.kind === "arrayLiteral"
        ? checkArrayInitializer(literalCore, context, node.init, target, role)
        : target.kind === "tuple" && node.init.kind === "tupleLiteral"
          ? checkTupleInitializer(literalCore, context, node.init, target, role)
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
  const refinement = node.annotation?.refinement;
  const unmet =
    rejectRefinedType(refinement, type) ??
    (refinement && rejectUnrefined(context, { value: node.init, type, refinement, role }));
  if (unmet) return unmet;
  const local = newLocal(context, node.name);
  const origin: RefOrigin | undefined =
    type.kind === "ref" || type.kind === "slice"
      ? (init.value.origin ?? (context.position.fnDepth > 0 ? "local" : "caller"))
      : undefined;
  // An immutable variable can never be reassigned, so a constant initializer
  // stays constant and later reads can fold through it.
  const constant = node.mutable ? undefined : constantValue(context, node.init);
  context.scope.names.set(node.name, {
    local,
    type,
    mutable: node.mutable,
    refinement,
    ...(origin === undefined ? {} : { origin }),
    ...(constant === undefined ? {} : { constant }),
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
  | TupleLiteralNode
  | TupleAccessNode
  | TupleAssignNode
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
    case "charLiteral":
      return Ok({ type: CHAR });
    case "stringLiteral":
      return Ok({ type: STRING_HANDLE });
    case "unary":
      return checkNegation(literalCore, context, node);
    case "binary":
      return checkBinary(context, node);
    case "if":
      return checkIf(context, node, literalCore);
    case "match":
      return checkMatch(context, node, literalCore);
    case "isType":
      return checkIsType(context, node, checkOperand);
    case "call":
      return checkCall(context, node, literalCore);
  }
}

/**
 * Dispatches type checking for any statement or expression: the statements
 * route here directly, everything else continues through dispatchExpression.
 * @param context - The checking context.
 * @param node - The node to check.
 * @returns The value or a diagnostic.
 */
function dispatch(context: CheckContext, node: StatementNode): Checked {
  switch (node.kind) {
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
    case "fieldAssign":
      return checkFieldAssign(literalCore, context, node);
    case "tupleAssign":
      return checkTupleAssign(literalCore, context, node);
    case "functionDecl":
      // Lowered into its own flow-graph region before checking begins.
      return Ok({ type: UNIT });
    case "structDecl":
      // Collected into the struct registry before checking begins.
      return Ok({ type: UNIT });
    default:
      return dispatchExpression(context, node);
  }
}

/** The statement kinds dispatch routes directly to themselves. */
type HandledStatement =
  | VariableDeclNode
  | AssignNode
  | CompoundAssignNode
  | DerefAssignNode
  | IndexAssignNode
  | FieldAssignNode
  | TupleAssignNode
  | FunctionDeclNode
  | StructDeclNode;

/**
 * Dispatches type checking for expression statements: reads, borrows, loops,
 * blocks, and composite literals and reads, with the value expressions
 * continuing through checkValueExpression.
 * @param context - The checking context.
 * @param node - The node to check.
 * @returns The value or a diagnostic.
 */
function dispatchExpression(
  context: CheckContext,
  node: Exclude<StatementNode, HandledStatement>,
): Checked {
  switch (node.kind) {
    case "variableRef":
    case "deref":
      return checkRead(context, node);
    case "ref":
      return checkRef(context, node);
    case "while":
      return checkWhile(context, node, literalCore);
    case "break":
    case "continue":
      return checkTransfer(context, node);
    case "block":
      return checkSequence(context, node, checkNode);
    case "arrayLiteral":
      return checkArrayLiteral(literalCore, context, node);
    case "tupleLiteral":
      return checkTupleLiteral(literalCore, context, node);
    case "tupleAccess":
      return checkTupleRead(literalCore, context, node);
    case "structLiteral":
      return checkStructLiteral(literalCore, context, node);
    case "fieldAccess":
      return checkFieldRead(literalCore, context, node);
    case "index":
      return checkIndexRead(literalCore, context, node);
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
export function checkNode(context: CheckContext, node: StatementNode): Checked {
  if (!depthEnter(context.budget)) {
    depthExit(context.budget);
    return tooDeep(node.span, context.budget.max);
  }
  const result = dispatch(context, node);
  if (result.ok) recordRange(context, node, result.value.type);
  depthExit(context.budget);
  return result;
}
