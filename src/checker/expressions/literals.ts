import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import { INTEGER_RANGES, isFloatTypeName, type IntegerTypeName } from "../../type-names.ts";
import type {
  ArithmeticOperator,
  AstNode,
  BinaryNode,
  CallNode,
  FieldAccessNode,
  IndexNode,
  LiteralNode,
  StatementNode,
  TupleAccessNode,
  UnaryNode,
} from "../../parser/ast.ts";
import type { CheckContext, Scope } from "../core/context.ts";
import { applyArithmetic } from "../../runtime/arithmetic.ts";
import { ARITHMETIC_OPERATORS, constantValue } from "../proofs/constants.ts";
import {
  isMaxQuotient,
  rejectUnprovenDivisor,
  rejectQuotientOverflow,
  rejectUnprovenOverflow,
  type Overflowable,
} from "../proofs/proofs.ts";
import {
  DEFAULT_FLOAT,
  FLOAT_TYPES,
  hasInferred,
  INTEGER_TYPES,
  isFloatScalar,
  isNarrowInteger,
  isNumeric,
  isStringHandle,
  isTypeParam,
  narrowRange,
  STRING_HANDLE,
  DEFAULT_INTEGER,
  sameType,
  typeName,
  type Type,
  bare,
} from "../core/types.ts";
import { fail, failCoded, type Checked, type PlaceValue, type Value } from "../core/shared.ts";
import { combine, known, point, rejectUnrefined, typeRange } from "../proofs/ranges.ts";
import type { Range } from "../core/context.ts";

/** The ranges the checked operands of a binary operation carry. */
interface OperandRanges {
  /** The left operand's range. */
  leftRange: Range | undefined;
  /** The right operand's range. */
  rightRange: Range | undefined;
}

/** The core checker callbacks the literal machinery needs, injected to keep imports acyclic. */
export interface LiteralCore {
  /** The core checker's recursive entry point. */
  checkNode: (context: CheckContext, node: StatementNode) => Checked;
  /** Checks that a node has the required type. */
  expectType: (context: CheckContext, node: AstNode, expected: Type, role: string) => Checked;
  /** Resolves a variable or dereference expression to the storage it names. */
  checkPlace: (context: CheckContext, node: AstNode) => Result<PlaceValue, Diagnostic>;
  /** Checks an array or tuple literal against the same kind of expected type. */
  checkComposite: (
    context: CheckContext,
    node: AstNode,
    target: Type,
    role: string,
  ) => Checked | undefined;
  /** Checks a node whose surroundings expect a numeric width, when they do. */
  checkExpecting: (context: CheckContext, node: StatementNode, width: Type | undefined) => Checked;
}

/**
 * Resolves the static type of a variable or dereference place expression
 * without emitting instructions: unknown names yield undefined, and each
 * dereference peels one reference layer off the base type.
 * @param context - The checking context.
 * @param node - The place expression.
 * @returns The underlying type, or undefined when it cannot be resolved.
 */
export function peekPlaceType(context: CheckContext, node: AstNode): Type | undefined {
  if (node.kind === "variableRef") {
    let scope: Scope | undefined = context.scope;
    while (scope) {
      const found = scope.names.get(node.name);
      if (found) return found.type;
      scope = scope.parent;
    }
    return undefined;
  }
  if (node.kind !== "deref") return undefined;
  const inner = peekPlaceType(context, node.operand);
  return inner?.kind === "ref" ? inner.inner : inner;
}

/**
 * Resolves the element type of an element access chain like 't.0.1'. The base
 * is a place for the first access and itself an access for nested ones, since
 * nested tuples make chains reachable; unresolvable bases yield undefined.
 * @param context - The checking context.
 * @param node - The element access whose element type to resolve.
 * @returns The element type, or undefined when the base cannot be resolved.
 */
function tupleElementType(context: CheckContext, node: TupleAccessNode): Type | undefined {
  const base = node.target;
  const found =
    base.kind === "tupleAccess" ? tupleElementType(context, base) : peekPlaceType(context, base);
  return found?.kind === "tuple" ? found.elements[node.index] : undefined;
}

/**
 * Finds the numeric width an expression subtree explicitly demands: suffixed
 * literals declare it directly, reads of numeric-typed places carry it along,
 * and a call whose callee resolves to a numeric result demands it the same
 * way.
 * @param context - The checking context.
 * @param node - The expression subtree to scan.
 * @returns The demanded numeric width, or undefined.
 */
export function numericDemand(context: CheckContext, node: AstNode): Type | undefined {
  const found = demandedPlace(context, node);
  // A demand is a width only: a place's condition says nothing about a result.
  return found && bare(found);
}

/**
 * Finds the type, condition included, of whatever an expression demands from.
 * @param context - The checking context.
 * @param node - The expression subtree to scan.
 * @returns The demanding type, or undefined.
 */
function demandedPlace(context: CheckContext, node: AstNode): Type | undefined {
  switch (node.kind) {
    case "literal": {
      const suffix = node.suffix;
      if (suffix === undefined) return undefined;
      return isFloatTypeName(suffix) ? FLOAT_TYPES[suffix] : INTEGER_TYPES[suffix];
    }
    case "unary":
      return numericDemand(context, node.operand);
    case "binary":
      return numericDemand(context, node.left) ?? numericDemand(context, node.right);
    case "call":
      return callDemand(context, node);
    default:
      return placeDemand(context, node);
  }
}

/**
 * Finds the narrow width a value construct's results demand, looking through
 * blocks, 'if' branches and 'match' arms. A block that declares variables
 * demands nothing, since its names are not in scope yet.
 * @param context - The checking context.
 * @param node - The branch, arm or construct.
 * @returns The demanded width, or undefined.
 */
export function valueDemand(context: CheckContext, node: StatementNode): Type | undefined {
  switch (node.kind) {
    case "block": {
      const tail = node.hasTail ? node.body.at(-1) : undefined;
      if (tail === undefined || node.body.some((s) => s.kind === "variableDecl")) return undefined;
      return valueDemand(context, tail);
    }
    case "if":
      if (node.alternate === undefined) return undefined;
      return valueDemand(context, node.consequent) ?? valueDemand(context, node.alternate);
    case "match":
      return node.arms.map((arm) => valueDemand(context, arm.body)).find(Boolean);
    case "binary":
      return ARITHMETIC_OPERATORS.includes(node.operator)
        ? numericDemand(context, node)
        : undefined;
    case "literal":
    case "unary":
    case "variableRef":
    case "deref":
    case "index":
    case "call":
    case "fieldAccess":
    case "tupleAccess":
      return numericDemand(context, node);
    default:
      return undefined;
  }
}

/**
 * Finds the numeric width a call demands through its result: the callee
 * resolves like a call site does, a variable in scope shadowing the function
 * table, and the resolved result's width is the demand when it is an integer
 * width or a float.
 * @param context - The checking context.
 * @param node - The call expression.
 * @returns The demanded numeric width, or undefined.
 */
function callDemand(context: CheckContext, node: CallNode): Type | undefined {
  let ret: Type | undefined;
  let variableFound = false;
  let scope: Scope | undefined = context.scope;
  while (scope) {
    const found = scope.names.get(node.callee);
    if (found !== undefined) {
      variableFound = true;
      if (found.type.kind === "fn") ret = found.type.ret;
      break;
    }
    scope = scope.parent;
  }
  if (!variableFound) ret = context.declarations.functions.get(node.callee)?.ret;
  return ret !== undefined && isNumeric(ret) ? ret : undefined;
}

/**
 * Finds the numeric width an index read demands: the element type of the
 * array or slice being indexed, when it is an integer width or a float.
 * @param context - The checking context.
 * @param node - The index expression.
 * @returns The demanded numeric width, or undefined.
 */
function indexDemand(context: CheckContext, node: IndexNode): Type | undefined {
  const found = peekPlaceType(context, node.target);
  const element = found?.kind === "array" || found?.kind === "slice" ? found.element : undefined;
  return element !== undefined && isNumeric(element) ? element : undefined;
}

/**
 * Finds the numeric width a tuple element read demands: the element's own
 * type through the whole access chain, when it is an integer width or a float.
 * @param context - The checking context.
 * @param node - The tuple access expression.
 * @returns The demanded numeric width, or undefined.
 */
function tupleDemand(context: CheckContext, node: TupleAccessNode): Type | undefined {
  const element = tupleElementType(context, node);
  return element !== undefined && isNumeric(element) ? element : undefined;
}

/**
 * Finds the numeric width a struct field read demands: the field's declared
 * type, when it is an integer width or a float.
 * @param context - The checking context.
 * @param node - The field access expression.
 * @returns The demanded numeric width, or undefined.
 */
function fieldDemand(context: CheckContext, node: FieldAccessNode): Type | undefined {
  const found =
    node.target.kind === "stringLiteral" ? STRING_HANDLE : peekPlaceType(context, node.target);
  if (found !== undefined && isStringHandle(found)) {
    return node.field === "length" ? INTEGER_TYPES.USize : undefined;
  }
  if (found?.kind !== "struct") return undefined;
  const field = context.declarations.structs.get(found.name)?.fields.get(node.field);
  return field !== undefined && isNumeric(field.type) ? field.type : undefined;
}

/**
 * Finds the numeric width a read of storage demands: the place's own type
 * when it is an integer width or a float, the element or field type when it
 * is a read through an array, slice, tuple, or struct, and nothing otherwise.
 * @param context - The checking context.
 * @param node - The expression to scan.
 * @returns The demanded numeric width, or undefined.
 */
function placeDemand(context: CheckContext, node: AstNode): Type | undefined {
  switch (node.kind) {
    case "variableRef":
    case "deref": {
      const found = peekPlaceType(context, node);
      return found !== undefined && isNumeric(found) ? found : undefined;
    }
    case "index":
      return indexDemand(context, node);
    case "tupleAccess":
      return tupleDemand(context, node);
    case "fieldAccess":
      return fieldDemand(context, node);
    default:
      return undefined;
  }
}

/**
 * Collects the distinct numeric widths demanded across an operation's
 * operands. More than one distinct demand means they cannot share a width.
 * @param context - The checking context.
 * @param sides - The operand expressions to scan.
 * @returns The distinct demands, in order of discovery.
 */
export function collectDemands(context: CheckContext, sides: readonly AstNode[]): Type[] {
  const demands: Type[] = [];
  for (const side of sides) {
    const demand = numericDemand(context, side);
    if (demand !== undefined && !demands.some((t) => sameType(t, demand))) demands.push(demand);
  }
  return demands;
}

/**
 * Builds the diagnostic for two operands that demand different widths.
 * @param first - The first demanded width.
 * @param second - The conflicting demanded width.
 * @param span - Where the operation is written.
 * @returns A failed result.
 */
export function incompatibleWidths(
  first: Type,
  second: Type,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return failCoded(
    "type.widthConflict",
    `Operands demand different numeric widths (${typeName(first)} and ${typeName(second)})`,
    "one expression cannot mix two suffixed numeric types, integer or float",
    "suffix every literal with one width, or drop the suffixes to let them share one width",
    span,
  );
}

/**
 * Tests whether an expression is pure numeric syntax whose unsuffixed literals
 * can all adopt a shared width.
 * @param node - The expression to test.
 * @returns True for unsuffixed literals, negations, and arithmetic binaries.
 */
export function adoptable(node: AstNode): boolean {
  return (
    (node.kind === "literal" && node.suffix === undefined) ||
    node.kind === "unary" ||
    (node.kind === "binary" && ARITHMETIC_OPERATORS.includes(node.operator))
  );
}

/**
 * Tests whether pure numeric syntax contains an unsuffixed float-form
 * literal, so a width-less operation or negation defaults to the float family
 * rather than the integer one.
 * @param node - The expression to scan.
 * @returns True when a fractional literal stands unsuffixed anywhere in the
 * literals, negations, and arithmetic binaries beneath it.
 */
export function hasFloatLiteral(node: AstNode): boolean {
  switch (node.kind) {
    case "literal":
      return node.isFloat === true && node.suffix === undefined;
    case "unary":
      return hasFloatLiteral(node.operand);
    case "binary":
      return (
        ARITHMETIC_OPERATORS.includes(node.operator) &&
        (hasFloatLiteral(node.left) || hasFloatLiteral(node.right))
      );
    default:
      return false;
  }
}

/**
 * Finds the default numeric width of width-less pure numeric syntax: the
 * float default when an unsuffixed float-form literal stands anywhere in it,
 * the integer default otherwise.
 * @param node - The expression to scan.
 * @returns 'F64' or 'I32', the width unsuffixed literals take with no demand.
 */
export function defaultWidth(node: AstNode): Type {
  return hasFloatLiteral(node) ? DEFAULT_FLOAT : DEFAULT_INTEGER;
}

/**
 * Checks an operand of a unified numeric operation so that unsuffixed literals
 * adopt the operation's shared numeric type. Purely numeric syntax adopts
 * recursively; every other shape is checked on its own and validated against
 * the target.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The operand expression.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @param role - What the operand is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
export function checkAdopted(
  core: LiteralCore,
  context: CheckContext,
  node: AstNode,
  target: Type,
  role: string,
): Result<Value, Diagnostic> {
  // A constant entering a narrow width is range-checked wherever it comes
  // from, so one value is accepted or rejected regardless of its syntax. The
  // whole expression folds here, so the internal descent skips its own
  // operands' raw pieces ('-128' is one constant, not the literal 128).
  const range = narrowRange(target);
  if (range !== undefined) {
    const folded = constantValue(context, node);
    if (folded !== undefined && (folded < range[0] || folded > range[1])) {
      return narrowOverflow(folded, typeName(target), range, node.span);
    }
  }
  return adoptOperand(core, context, node, target, role);
}

/**
 * Adopts an operand without the entry range check, which the exported
 * wrapper already performed on the whole expression.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The operand expression.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @param role - What the operand is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
function adoptOperand(
  core: LiteralCore,
  context: CheckContext,
  node: AstNode,
  target: Type,
  role: string,
): Result<Value, Diagnostic> {
  if (node.kind === "literal" && node.suffix === undefined) {
    return adoptUnsuffixedLiteral(node, target, role);
  }
  if (
    node.kind === "unary" ||
    (node.kind === "binary" && ARITHMETIC_OPERATORS.includes(node.operator))
  ) {
    if (node.kind === "unary") {
      // A negated suffixed literal folds through the same definition the
      // negation check uses, so '-128I8' adopts I8 instead of failing on 128.
      const folded = negatedSuffixedLiteral(node);
      if (folded !== undefined) return folded;
    }
    let value =
      node.kind === "unary"
        ? adoptOperand(core, context, node.operand, target, `Operand of '-'`)
        : checkBinaryPair(core, context, node, target);
    if (value.ok && node.kind === "unary") {
      const { operand, span } = node;
      const leftRange = value.value.range;
      const inner = known(context, operand, leftRange);
      const range = inner ? combine("-", point(0), inner) : typeRange(target);
      const negation: Overflowable = { op: "neg", left: operand, leftRange, type: target, span };
      value = rejectUnprovenOverflow(context, negation) ?? Ok({ type: target, range });
    }
    return value;
  }
  const value = core.checkExpecting(context, node, target);
  if (!value.ok || sameType(value.value.type, target)) return value;
  // Inside an inference window a placeholder operand adopts the operation's
  // shared type, so the surrounding structure decides rather than this one.
  if (context.position.inferring && hasInferred(value.value.type)) return Ok({ type: target });
  return failCoded(
    "type.mismatch",
    `${role} has type ${typeName(value.value.type)}`,
    `it must be ${typeName(target)}`,
    `use a ${typeName(target)} expression`,
    node.span,
  );
}

/**
 * Adopts an unsuffixed literal into a shared numeric width: a float-form
 * literal enters only float widths, while an integer-form literal adopts any
 * numeric width — which is what makes '13.0F64 + 1' lawful — and only an
 * integer width bounds the value with a range.
 * @param node - The unsuffixed literal to adopt.
 * @param target - The shared numeric width.
 * @param role - What the operand is used as, for diagnostics.
 * @returns The adopted value or a diagnostic.
 */
function adoptUnsuffixedLiteral(
  node: LiteralNode,
  target: Type,
  role: string,
): Result<Value, Diagnostic> {
  if (node.isFloat === true && !isFloatScalar(target)) {
    return floatIntoIntegerWidth(role, target, node.span);
  }
  if (node.isFloat !== true && !Number.isSafeInteger(node.value)) return unsafeLiteral(node.span);
  const range = isFloatScalar(target) ? undefined : point(node.value);
  return Ok({ type: target, range });
}

/**
 * Builds the diagnostic for a float-form literal entering an integer width:
 * the strict mixing rule lets an integer-form literal adopt any numeric
 * width, but a float-form literal only ever adopts a float width.
 * @param role - What the operand is used as, for diagnostics.
 * @param target - The integer width the literal cannot enter.
 * @param span - Where the literal is written.
 * @returns A failed result.
 */
function floatIntoIntegerWidth(
  role: string,
  target: Type,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return failCoded(
    "type.widthConflict",
    `${role} is a float literal, which cannot enter the integer width ${typeName(target)}`,
    "a float-form literal only adopts a float width, while an integer-form literal adopts any numeric width",
    "compute in a float width such as 'F64', or write the operand as an integer",
    span,
  );
}

/**
 * Builds the static overflow diagnostic for a constant that leaves a narrow
 * width's range, whether it folded inside an operation or is adopted into
 * the width by annotation, parameter, return, or element demand.
 * @param folded - The value the constant folds to.
 * @param name - The width's language name.
 * @param range - The width's inclusive bounds.
 * @param span - Where the constant is written.
 * @returns A failed result.
 */
export function narrowOverflow(
  folded: number,
  name: string,
  range: readonly [number, number],
  span: SourceSpan,
): Result<never, Diagnostic> {
  return fail(
    `Constant ${folded} does not fit ${name}`,
    `${name} holds values from ${range[0]} to ${range[1]}`,
    "keep the constant within that range, or use a wider integer type",
    span,
  );
}

/**
 * Rejects an operation on two constants whose result leaves its width, or the
 * safe-integer range every width is held in.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param operator - Its arithmetic operator.
 * @param target - The shared numeric type.
 * @param range - The width's bounds.
 * @returns The diagnostic, or undefined when nothing constant is out of range.
 */
function rejectConstantResult(
  context: CheckContext,
  node: BinaryNode,
  operator: ArithmeticOperator,
  target: Type,
  range: readonly [number, number],
): Result<never, Diagnostic> | undefined {
  const left = constantValue(context, node.left);
  const right = constantValue(context, node.right);
  if (left === undefined || right === undefined) return undefined;
  const folded = applyArithmetic(operator, left, right);
  if (!Number.isSafeInteger(folded)) {
    // On '/' and '%' an unsafe result can only come from a zero divisor,
    // which the divisor check already rejects.
    if (operator === "/" || operator === "%") return undefined;
    return failCoded(
      "type.overflow",
      `Integer overflow in ${left} ${operator} ${right}`,
      `the result's magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
      "use smaller constants",
      node.span,
    );
  }
  if (folded >= range[0] && folded <= range[1]) return undefined;
  return narrowOverflow(folded, typeName(target), range, node.span);
}

/**
 * Rejects an arithmetic binary whose operands fold to a constant zero
 * divisor, or whose constant operands overflow the operation's shared narrow
 * width. Every other pair folds to nothing and passes.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The shared numeric type.
 * @param operands - The ranges the operands' values carry.
 * @returns The fault's diagnostic, or undefined when the pair is sound.
 */
function rejectFoldedFaults(
  context: CheckContext,
  node: BinaryNode,
  target: Type,
  operands: OperandRanges,
): Result<never, Diagnostic> | undefined {
  const { operator } = node;
  const bound = operator === "/" && isMaxQuotient(context, node.left, node.right, target);
  if (!bound && (operator === "/" || operator === "%")) {
    const { rightRange } = operands;
    const unproven = rejectUnprovenDivisor(context, operator, node.right, node.span, rightRange);
    if (unproven !== undefined) return unproven;
  }
  if (
    operator !== "+" &&
    operator !== "-" &&
    operator !== "*" &&
    operator !== "/" &&
    operator !== "%"
  )
    return undefined;
  const range = isNarrowInteger(target) ? narrowRange(target) : undefined;
  if (range === undefined) return undefined;
  const outside = rejectConstantResult(context, node, operator, target, range);
  if (outside !== undefined) return outside;
  const { span } = node;
  if (operator === "%") return undefined;
  if (operator === "/") {
    return rejectQuotientOverflow(context, {
      ...operands,
      left: node.left,
      right: node.right,
      type: target,
      span,
    });
  }
  return rejectUnprovenOverflow(context, {
    ...operands,
    op: operator,
    left: node.left,
    right: node.right,
    type: target,
    span,
  });
}

/**
 * Finds what a checked arithmetic binary evaluates to.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The width it computes in.
 * @param operands - The ranges its operands' values carry.
 * @returns The combined range, or the width's when nothing narrows it.
 */
function resultRange(
  context: CheckContext,
  node: BinaryNode,
  target: Type,
  operands: OperandRanges,
): Range | undefined {
  const { operator } = node;
  const left = known(context, node.left, operands.leftRange);
  const right = known(context, node.right, operands.rightRange);
  const additive = operator === "+" || operator === "-" || operator === "*";
  return additive && left && right ? combine(operator, left, right) : typeRange(target);
}

/**
 * Builds the diagnostic for an arithmetic operation on an operand of the
 * symbolic kind: a type parameter names no width, so no proof of the result
 * can ever hold, and the strict rule rejects the operation outright.
 * @param operator - The operation's operator, as written; '-' for negation.
 * @param type - The operand's type-parameter type, named in the message.
 * @param span - Where the operation is written.
 * @returns The fault's diagnostic.
 */
function paramOperationFault(
  operator: string,
  type: Type,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return failCoded(
    "type.overflow",
    `Overflow of ${typeName(type)} is not ruled out for '${operator}'`,
    "a type parameter names no width, so no constant, condition, or guard can prove the result fits",
    "move the operation outside the generic function, where every width is concrete",
    span,
  );
}

/**
 * Checks both operands of an arithmetic binary against their shared numeric
 * type, producing that type as the operation's result. The operands adopt
 * without individual range checks — an operation range-checks its folded
 * result, not its pieces, so '128 - 256' may lawfully yield -128 in I8.
 * An operand of the symbolic kind — a type parameter — names no width, so the
 * operation is rejected outright. Constant operands still fold for the
 * zero-divisor and overflow checks. A float-typed division records its site
 * as a runtime fact, since a truncating quotient would diverge between the
 * execution strategies.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @returns The checked pair's result or a diagnostic.
 */
export function checkBinaryPair(
  core: LiteralCore,
  context: CheckContext,
  node: BinaryNode,
  target: Type,
): Result<Value, Diagnostic> {
  // An operand of the symbolic kind names no width: the strict rule rejects
  // every operation on it before adoption can pick a width for the result.
  for (const side of [node.left, node.right]) {
    const found = peekPlaceType(context, side);
    if (found !== undefined && isTypeParam(found)) {
      return paramOperationFault(node.operator, found, node.span);
    }
  }
  // A float-typed division keeps its fraction: record the site so both
  // execution strategies compute it without truncation, since runtime values
  // carry no types.
  if (node.operator === "/" && isFloatScalar(target)) context.floatDivision.add(node);
  const left = adoptOperand(core, context, node.left, target, `Left operand of '${node.operator}'`);
  if (!left.ok) return left;
  const right = adoptOperand(
    core,
    context,
    node.right,
    target,
    `Right operand of '${node.operator}'`,
  );
  if (!right.ok) return right;
  const operands = { leftRange: left.value.range, rightRange: right.value.range };
  const fault = rejectFoldedFaults(context, node, target, operands);
  return fault ?? Ok({ type: target, range: resultRange(context, node, target, operands) });
}

/**
 * Checks a value written into a place of a known type. A numeric width
 * target — an integer width or a float — lets unsuffixed literals adopt it;
 * every other target keeps the strict rule that a variable's type never
 * changes.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The value expression.
 * @param target - The target place's static type.
 * @param role - What the value is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
export function checkAssigned(
  core: LiteralCore,
  context: CheckContext,
  node: AstNode,
  target: Type,
  role: string,
): Result<Value, Diagnostic> {
  if (!isNumeric(target)) {
    const composite = core.checkComposite(context, node, target, role);
    return composite ?? core.expectType(context, node, target, role);
  }
  const demand = numericDemand(context, node);
  if (demand !== undefined && !sameType(demand, target)) {
    return failCoded(
      "type.widthConflict",
      `${role} demands ${typeName(demand)}, but the target holds ${typeName(target)}`,
      "a variable's type never changes and widths do not convert implicitly",
      `suffix every literal with '${typeName(target)}', or assign a value already of ${typeName(target)}`,
      node.span,
    );
  }
  const checked = checkAdopted(core, context, node, bare(target), role);
  if (!checked.ok) return checked;
  const { range } = checked.value;
  return rejectUnrefined(context, { value: node, type: target, role, range }) ?? checked;
}

/**
 * Checks that a literal value fits its declared width, folding it to that type.
 * @param value - The literal's magnitude after any negation is applied.
 * @param name - The suffixed width the literal declares.
 * @param span - Where the literal is written.
 * @returns The typed value or an out-of-range diagnostic.
 */
export function fitWidth(value: number, name: IntegerTypeName, span: SourceSpan): Checked {
  const [min, max] = INTEGER_RANGES[name];
  if (value >= min && value <= max) return Ok({ type: INTEGER_TYPES[name] });
  return fail(
    `Literal ${value} does not fit ${name}`,
    `${name} holds values from ${min} to ${max}`,
    "use a value within that range, or suffix it with a wider integer type",
    span,
  );
}

/**
 * Builds the out-of-range diagnostic for a literal too large for any number.
 * @param span - Where the literal is written.
 * @returns A failed result.
 */
export function unsafeLiteral(span: SourceSpan): Result<never, Diagnostic> {
  return fail(
    "Integer literal out of range",
    `its magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
    "use a smaller number",
    span,
  );
}

/**
 * Checks a numeric literal, folding a suffixed one to its declared width. A
 * float-form literal — written with a fractional part or a float-width
 * suffix — takes its suffix's width, or the default float when unsuffixed;
 * floats carry no range, so no fit check applies to them.
 * @param node - The literal node.
 * @returns The typed value or a diagnostic.
 */
export function checkLiteral(node: LiteralNode): Checked {
  const { suffix } = node;
  if (suffix !== undefined && isFloatTypeName(suffix)) return Ok({ type: FLOAT_TYPES[suffix] });
  if (node.isFloat === true) return Ok({ type: DEFAULT_FLOAT });
  if (!Number.isSafeInteger(node.value)) return unsafeLiteral(node.span);
  return fitWidth(node.value, suffix ?? "I32", node.span);
}

/**
 * Checks unary negation. Negation folds into a directly suffixed literal, so
 * '-128I8' checks the negated value against the width; otherwise the operand
 * adopts the width it demands, defaulting to the float default when the
 * operand is float-form and 'I32' otherwise. An operand of the symbolic kind
 * — a type parameter — names no width, so the negation is rejected outright.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The negation node.
 * @returns The typed value or a diagnostic.
 */
export function checkNegation(core: LiteralCore, context: CheckContext, node: UnaryNode): Checked {
  const folded = negatedSuffixedLiteral(node);
  if (folded !== undefined) return folded;
  const operand = peekPlaceType(context, node.operand);
  if (operand !== undefined && isTypeParam(operand)) {
    return paramOperationFault("-", operand, node.span);
  }
  const target = numericDemand(context, node.operand) ?? defaultWidth(node.operand);
  const checked = checkAdopted(core, context, node, target, "Cannot negate: operand");
  return checked.ok ? Ok({ type: target }) : checked;
}

/**
 * Folds a negated directly suffixed literal into its declared width — the one
 * definition both the negation check and operand adoption share.
 * @param node - The unary node.
 * @returns The typed value or an out-of-range diagnostic, or undefined when
 * the operand is not a directly suffixed literal.
 */
function negatedSuffixedLiteral(node: UnaryNode): Checked | undefined {
  const { operand } = node;
  if (operand.kind !== "literal" || operand.suffix === undefined) return undefined;
  const { suffix } = operand;
  // A negated float-form literal takes its width as written: '-13.0F32' is
  // the F32 value -13, and no range check applies to floats.
  if (isFloatTypeName(suffix)) return Ok({ type: FLOAT_TYPES[suffix] });
  if (!Number.isSafeInteger(-operand.value)) return unsafeLiteral(node.span);
  return fitWidth(-operand.value, suffix, node.span);
}
