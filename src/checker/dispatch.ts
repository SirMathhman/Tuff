import { Ok, type Result } from "../result.ts";

import { evaluatedRange } from "./proofs/ranges.ts";
import { ARITHMETIC_OPERATORS } from "./proofs/constants.ts";
import type { Diagnostic, SourceSpan } from "../diagnostic/diagnostic.ts";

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
  ForNode,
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
  TypeAliasDeclNode,
  VariableDeclNode,
  VariableRefNode,
  WhileNode,
} from "../parser/ast.ts";
import { isPlaceNode } from "../parser/ast.ts";

import { emit, lookup, lookupClassified, newLocal } from "./core/context.ts";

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
  isTypeParam,
  sameType,
  typeName,
  UNIT,
  type Type,
  bare,
  conditionsOf,
  widens,
} from "./core/types.ts";

import { checkMatch } from "./expressions/match.ts";

import { checkExpecting, checkIf } from "./expressions/branches.ts";

import { checkAssign, checkCompoundAssign, checkDerefAssign } from "./expressions/assignments.ts";

import { checkRef } from "./expressions/references.ts";

import { checkFor, checkSequence, checkTransfer, checkWhile } from "./statements/flow.ts";

import { checkIsType } from "./expressions/is-types.ts";
import { checkLogicalNot, checkLogicalPair } from "./expressions/logic.ts";

import { checkCall } from "./declarations/calls.ts";
import { checkLambda } from "./declarations/lambdas.ts";
import {
  checkArrayLiteral,
  checkIndexAssign,
  checkIndexRead,
  checkArrayInitializer,
} from "./expressions/arrays.ts";

import {
  checkTupleAssign,
  checkTupleLiteral,
  checkTupleRead,
  checkTupleInitializer,
} from "./expressions/tuples.ts";

import { checkFieldAssign, checkFieldRead, checkStructLiteral } from "./declarations/structs.ts";

import { deferInference, fail, failCoded, type Checked, type PlaceValue } from "./core/shared.ts";

import {
  adoptable,
  checkAdopted,
  checkLiteral,
  collectDemands,
  defaultWidth,
  incompatibleWidths,
  peekPlaceType,
  type LiteralCore,
} from "./expressions/literals.ts";
import { checkDeclaration } from "./declarations/variables.ts";
import { adoptCompoundOperand, checkBinaryPair, checkNegation } from "./expressions/arithmetic.ts";

/** The core checker callbacks handed to the literal and array machinery. */
export const literalCore: LiteralCore = {
  checkNode,
  expectType,
  checkPlace,
  checkComposite,
  checkExpecting: (context, node, width) => checkExpecting(literalCore, context, node, width),
  adoptCompound: (context, node, target) =>
    adoptCompoundOperand(literalCore, context, node, target),
};

/**
 * Checks an array or tuple literal against an expected type of the same kind,
 * so each element adopts and proves what that type demands.
 * @param context - The checking context.
 * @param node - The expression.
 * @param target - The expected type.
 * @param role - What the node is used as, for diagnostics.
 * @returns The checked value, or undefined when this is not such a literal.
 */
function checkComposite(
  context: CheckContext,
  node: AstNode,
  target: Type,
  role: string,
): Checked | undefined {
  if (target.kind === "array" && node.kind === "arrayLiteral") {
    return checkArrayInitializer(literalCore, context, node, target, role);
  }
  if (target.kind === "tuple" && node.kind === "tupleLiteral") {
    return checkTupleInitializer(literalCore, context, node, target, role);
  }
  return undefined;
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
  if (widens(value.value.type, expected)) return Ok({ ...value.value, type: expected });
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
  return Ok({ type: fnType(sig.paramTypes, sig.ret ?? INFERRED) });
}

/**
 * Tests whether a captured binding holds a view into storage the closure does
 * not own: a reference or a slice. A string handle is exempt — it points at no
 * storage and cannot dangle, so capturing one is a value copy like any other.
 * @param type - The captured binding's type.
 * @returns True when capturing it would copy a view that cannot outlive its target.
 */
function isCapturedView(type: Type): boolean {
  return type.kind === "slice" || (type.kind === "ref" && !isStringHandle(type));
}

/**
 * Checks a variable or dereference path without reading it.
 * @param context - The checking context.
 * @param node - The path expression.
 * @returns The place or a diagnostic.
 */
function checkPlace(context: CheckContext, node: AstNode): Result<PlaceValue, Diagnostic> {
  if (node.kind === "variableRef") {
    const found = lookupClassified(context, node.name, node.span);
    if (!found.ok) return found;
    const { info, captured } = found.value;
    const { local, type, mutable, origin } = info;
    // A captured reference or slice copies a view into storage whose lifetime
    // the closure does not own; a string handle is a value, not a view.
    if (captured && isCapturedView(type)) {
      return fail(
        `Variable '${node.name}' cannot be captured`,
        "it holds a reference or slice — a view into storage whose lifetime the closure does not own, and the copy a capture takes cannot keep the target alive",
        `read through it outside the lambda and capture the value instead, e.g. 'let v = *${node.name}; let f = () => v'`,
        node.span,
      );
    }
    return Ok({
      place: { local, derefs: 0 },
      type,
      writable: mutable,
      ...(origin === undefined ? {} : { origin }),
      ...(captured ? { captured } : {}),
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

  const operand = checkPlace(context, node.operand);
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
  if (!isPlaceNode(node)) return checkNode(context, node);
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
 * in the operation, width-less float-form syntax computes in the default
 * float, and constant pairs fold through checkBinaryPair's zero-divisor and
 * narrow-overflow checks. Comparisons inspect their operands without moving
 * them.
 * @param context - The checking context.
 * @param node - The binary node.
 * @returns The value or a diagnostic.
 */
function checkBinary(context: CheckContext, node: BinaryNode): Checked {
  const { operator, span } = node;
  // Logical operators combine bools and demand no numeric width, so they bypass
  // the demand collection and the arithmetic and comparison paths entirely.
  if (operator === "&&" || operator === "||") {
    return checkLogicalPair(context, node, checkOperand);
  }
  const [first, second] = collectDemands(context, [node.left, node.right]);
  if (first !== undefined && second !== undefined) return incompatibleWidths(first, second, span);

  if (ARITHMETIC_OPERATORS.includes(operator)) {
    return checkBinaryPair(literalCore, context, node, first ?? defaultWidth(node));
  }

  // Equality on a type parameter is rejected like every other operation on a
  // parameter-typed value: the strict rule allows none, and letting same-param
  // pairs through would compile struct comparisons the language refuses.
  if (operator === "==" || operator === "!=") {
    for (const side of [node.left, node.right]) {
      const found = peekPlaceType(context, side);
      if (found !== undefined && isTypeParam(found)) {
        return failCoded(
          "type.paramUnsupported",
          "A comparison of type parameters is not defined",
          "a type parameter names no concrete type, and the strict rule rejects every operation on a parameter-typed value",
          "compare the instantiated values at the call site, where every type is concrete",
          span,
        );
      }
    }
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
 * The expression kinds dispatched by checkValueExpression: every statement kind
 * that dispatch handles directly is excluded from this union.
 */
type ValueExpression = Exclude<
  StatementNode,
  | VariableDeclNode
  | FunctionDeclNode
  | StructDeclNode
  | TypeAliasDeclNode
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
  | ForNode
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
      return node.operator === "!"
        ? checkLogicalNot(context, node, checkOperand)
        : checkNegation(literalCore, context, node);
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
    case "lambda":
      return checkLambda(literalCore, context, node);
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
      return checkDeclaration(context, node, literalCore);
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
    case "typeAlias":
      // Collected into the alias registry before checking begins.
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
  | StructDeclNode
  | TypeAliasDeclNode;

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
    case "for":
      return checkFor(context, node, literalCore);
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
 * Checks a node and records its proven range.
 * @param context - The checking context.
 * @param node - The node to check.
 * @returns The value or a diagnostic.
 */
export function checkNode(context: CheckContext, node: StatementNode): Checked {
  const result = dispatch(context, node);
  if (result.ok) {
    // A value read from a conditioned place is not itself conditioned.
    result.value.range ??= evaluatedRange(context, node, result.value.type);
    if (conditionsOf(result.value.type).length > 0) result.value.type = bare(result.value.type);
  }
  return result;
}
