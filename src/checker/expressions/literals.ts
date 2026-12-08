import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import { depthEnter, depthExit } from "../../depth.ts";
import { INTEGER_RANGES, type IntegerTypeName } from "../../type-names.ts";
import type {
  AstNode,
  BinaryNode,
  BlockNode,
  CallNode,
  FieldAccessNode,
  IndexNode,
  LiteralNode,
  StatementNode,
  TupleAccessNode,
  UnaryNode,
} from "../../parser/ast.ts";
import { lookup, type CheckContext, type Scope } from "../core/context.ts";
import { applyArithmetic } from "../../runtime/arithmetic.ts";
import {
  hasInferred,
  INTEGER_TYPES,
  isNarrowInteger,
  narrowRange,
  NUMBER,
  sameType,
  typeName,
  type Type,
} from "../core/types.ts";
import { fail, failCoded, type Checked, type PlaceValue, type Value } from "../core/shared.ts";

/** The core checker callbacks the literal machinery needs, injected to keep imports acyclic. */
export interface LiteralCore {
  /** The core checker's recursive entry point. */
  checkNode: (context: CheckContext, node: StatementNode) => Checked;
  /** Checks that a node has the required type. */
  expectType: (context: CheckContext, node: AstNode, expected: Type, role: string) => Checked;
  /** Resolves a variable or dereference expression to the storage it names. */
  checkPlace: (context: CheckContext, node: AstNode) => Result<PlaceValue, Diagnostic>;
  /** Builds the nesting-limit diagnostic for a violated budget. */
  tooDeep: (span: SourceSpan, max: number) => Result<never, Diagnostic>;
  /** Checks a node whose surroundings expect a numeric width, when they do. */
  checkExpecting: (context: CheckContext, node: StatementNode, width: Type | undefined) => Checked;
}

/** The arithmetic operators, whose operands share one numeric type. */
export const ARITHMETIC_OPERATORS = ["+", "-", "*", "/", "%"];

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
 * Finds the narrow integer type an expression subtree explicitly demands:
 * suffixed literals declare it directly, reads of narrow-typed places carry
 * it along, and a call whose callee resolves to a narrow result demands it
 * the same way.
 * @param context - The checking context.
 * @param node - The expression subtree to scan.
 * @returns The demanded narrow integer type, or undefined.
 */
export function numericDemand(context: CheckContext, node: AstNode): Type | undefined {
  switch (node.kind) {
    case "literal":
      return node.suffix === undefined ? undefined : INTEGER_TYPES[node.suffix];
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
 * Finds the narrow integer type a call demands through its result: the callee
 * resolves like a call site does, a variable in scope shadowing the function
 * table, and the resolved result's width is the demand when it is narrow.
 * @param context - The checking context.
 * @param node - The call expression.
 * @returns The demanded narrow integer type, or undefined.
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
  return ret !== undefined && isNarrowInteger(ret) ? ret : undefined;
}

/**
 * Finds the narrow integer type an index read demands: the element type of
 * the array or slice being indexed, when it is narrow.
 * @param context - The checking context.
 * @param node - The index expression.
 * @returns The demanded narrow integer type, or undefined.
 */
function indexDemand(context: CheckContext, node: IndexNode): Type | undefined {
  const found = peekPlaceType(context, node.target);
  const element = found?.kind === "array" || found?.kind === "slice" ? found.element : undefined;
  return element !== undefined && isNarrowInteger(element) ? element : undefined;
}

/**
 * Finds the narrow integer type a tuple element read demands: the element's
 * own type through the whole access chain, when it is narrow.
 * @param context - The checking context.
 * @param node - The tuple access expression.
 * @returns The demanded narrow integer type, or undefined.
 */
function tupleDemand(context: CheckContext, node: TupleAccessNode): Type | undefined {
  const element = tupleElementType(context, node);
  return element !== undefined && isNarrowInteger(element) ? element : undefined;
}

/**
 * Finds the narrow integer type a struct field read demands: the field's
 * declared type, when it is narrow.
 * @param context - The checking context.
 * @param node - The field access expression.
 * @returns The demanded narrow integer type, or undefined.
 */
function fieldDemand(context: CheckContext, node: FieldAccessNode): Type | undefined {
  const found = peekPlaceType(context, node.target);
  if (found?.kind !== "struct") return undefined;
  const field = context.declarations.structs.get(found.name)?.fields.get(node.field);
  return field !== undefined && isNarrowInteger(field.type) ? field.type : undefined;
}

/**
 * Finds the narrow integer type a read of storage demands: the place's own
 * type when it is narrow, the element or field type when it is a read through
 * an array, slice, tuple, or struct, and nothing otherwise.
 * @param context - The checking context.
 * @param node - The expression to scan.
 * @returns The demanded narrow integer type, or undefined.
 */
function placeDemand(context: CheckContext, node: AstNode): Type | undefined {
  switch (node.kind) {
    case "variableRef":
    case "deref": {
      const found = peekPlaceType(context, node);
      return found !== undefined && isNarrowInteger(found) ? found : undefined;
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
 * Collects the distinct narrow integer types demanded across an operation's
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
    `Operands demand different integer widths (${typeName(first)} and ${typeName(second)})`,
    "one expression cannot mix two suffixed integer types",
    "suffix every literal with one width, or drop the suffixes to keep 'Int'",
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
 * Folds an expression into its constant value. Literals fold directly;
 * negation and arithmetic combine folded operands through the runtime's one
 * definition of numeric meaning; a variable read resolves to the constant its
 * declaration recorded (block-local bindings first, then the scope chain);
 * a block folds when every statement but its tail is a constant `let`.
 * Anything else — a call, a mutable or non-constant variable, a fold the
 * runtime rejects (overflow, a zero divisor) — yields undefined.
 * @param context - The checking context, for scope lookup.
 * @param node - The expression to fold.
 * @param locals - Constant bindings introduced inside the block being folded.
 * @returns The constant value, or undefined when it is not constant.
 */
export function constantValue(
  context: CheckContext,
  node: StatementNode,
  locals?: Map<string, number>,
): number | undefined {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "unary": {
      const inner = constantValue(context, node.operand, locals);
      return inner === undefined ? undefined : -inner;
    }
    case "binary": {
      const { operator } = node;
      if (
        operator !== "+" &&
        operator !== "-" &&
        operator !== "*" &&
        operator !== "/" &&
        operator !== "%"
      )
        return undefined;
      const left = constantValue(context, node.left, locals);
      const right = constantValue(context, node.right, locals);
      if (left === undefined || right === undefined) return undefined;
      const folded = applyArithmetic(operator, left, right, node.span);
      return folded.ok ? folded.value : undefined;
    }
    case "variableRef": {
      const local = locals?.get(node.name);
      if (local !== undefined) return local;
      let scope: Scope | undefined = context.scope;
      while (scope) {
        const found = scope.names.get(node.name);
        if (found !== undefined) return found.constant;
        scope = scope.parent;
      }
      return undefined;
    }
    case "block":
      // Copy on enter: inner bindings shadow outer ones inside the block but
      // cannot leak out, while outer block-local constants stay visible.
      return foldBlock(context, node, new Map(locals));
    default:
      return undefined;
  }
}

/**
 * Folds a block: every statement but the tail must be a `let` whose
 * initializer folds, contributing a block-local binding; the tail folds
 * against those bindings and the surrounding scope.
 * @param context - The checking context.
 * @param node - The block to fold.
 * @param locals - The block-local bindings collected so far.
 * @returns The tail's constant value, or undefined when the block is not constant.
 */
function foldBlock(
  context: CheckContext,
  node: BlockNode,
  locals: Map<string, number>,
): number | undefined {
  if (!node.hasTail) return undefined;
  const last = node.body.length - 1;
  for (const [index, statement] of node.body.entries()) {
    if (index === last) return constantValue(context, statement, locals);
    if (statement.kind !== "variableDecl") return undefined;
    const init = constantValue(context, statement.init, locals);
    if (init === undefined) return undefined;
    locals.set(statement.name, init);
  }
  return undefined;
}

/**
 * Builds the static zero-divisor diagnostic for an operation whose divisor
 * folds to the constant zero.
 * @param operator - The '/' or '%' operator the operation uses.
 * @param span - Where the operation is written.
 * @returns A failed result.
 */
function constantZeroDivisor(operator: "/" | "%", span: SourceSpan): Result<never, Diagnostic> {
  return failCoded(
    "type.divisionByZero",
    operator === "/" ? "Division by zero" : "Modulo by zero",
    `the right side of '${operator}' is the constant 0, so the operation can never run`,
    "change the divisor to a nonzero value, or guard the operation with 'if (divisor != 0)'",
    span,
  );
}

/**
 * Tests whether an expression is written purely from literals, so its value is
 * visible where it stands.
 * @param node - The expression.
 * @returns Whether no part of it reads anything.
 */
function writtenInPlace(node: AstNode): boolean {
  if (node.kind === "literal") return true;
  if (node.kind === "unary") return writtenInPlace(node.operand);
  return (
    node.kind === "binary" &&
    ARITHMETIC_OPERATORS.includes(node.operator) &&
    writtenInPlace(node.left) &&
    writtenInPlace(node.right)
  );
}

/**
 * Rejects a '/' or '%' whose divisor is the constant zero or is not proven
 * nonzero: only a nonzero constant written in place, or an immutable variable
 * inside 'if (name != 0)', is proof.
 * @param context - The checking context.
 * @param operator - The '/' or '%' operator the operation uses.
 * @param divisor - The right side of the operation.
 * @param span - Where the operation is written.
 * @returns The fault's diagnostic, or undefined when the divisor is proven.
 */
export function rejectUnprovenDivisor(
  context: CheckContext,
  operator: "/" | "%",
  divisor: AstNode,
  span: SourceSpan,
): Result<never, Diagnostic> | undefined {
  const folded = constantValue(context, divisor);
  if (folded === 0) return constantZeroDivisor(operator, span);
  if (folded !== undefined && writtenInPlace(divisor)) return undefined;
  if (divisor.kind === "variableRef") {
    const found = lookup(context, divisor.name, divisor.span);
    if (!found.ok) return found;
    if (context.position.nonzero.has(found.value)) return undefined;
  }
  const name = divisor.kind === "variableRef" ? divisor.name : "divisor";
  return failCoded(
    "type.divisionByZero",
    `${operator === "/" ? "Division" : "Modulo"} by zero is not ruled out`,
    `the right side of '${operator}' is not proven to be nonzero`,
    `bind the divisor with an immutable 'let' and guard the operation with 'if (${name} != 0)'`,
    span,
  );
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
    if (!Number.isSafeInteger(node.value)) return unsafeLiteral(node.span);
    return Ok({ type: target });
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
    // Recursive descent replaces the checkNode call, so it tracks the depth budget itself.
    if (!depthEnter(context.budget)) return core.tooDeep(node.span, context.budget.max);
    const value =
      node.kind === "unary"
        ? adoptOperand(core, context, node.operand, target, `Operand of '-'`)
        : checkBinaryPair(core, context, node, target);
    depthExit(context.budget);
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
 * Rejects an arithmetic binary whose operands fold to a constant zero
 * divisor, or whose constant operands overflow the operation's shared narrow
 * width. Every other pair folds to nothing and passes.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The shared numeric type.
 * @returns The fault's diagnostic, or undefined when the pair is sound.
 */
function rejectFoldedFaults(
  context: CheckContext,
  node: BinaryNode,
  target: Type,
): Result<never, Diagnostic> | undefined {
  const { operator } = node;
  if (operator === "/" || operator === "%") {
    const unproven = rejectUnprovenDivisor(context, operator, node.right, node.span);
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
  const left = constantValue(context, node.left);
  const right = constantValue(context, node.right);
  if (left === undefined || right === undefined) return undefined;
  const folded = applyArithmetic(operator, left, right, node.span);
  if (!folded.ok) return undefined;
  if (folded.value < range[0] || folded.value > range[1]) {
    return narrowOverflow(folded.value, typeName(target), range, node.span);
  }
  return undefined;
}

/**
 * Checks both operands of an arithmetic binary against their shared numeric
 * type, producing that type as the operation's result. The operands adopt
 * without individual range checks — an operation range-checks its folded
 * result, not its pieces, so '128 - 256' may lawfully yield -128 in I8.
 * Constant operands still fold for the zero-divisor and overflow checks.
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
  const fault = rejectFoldedFaults(context, node, target);
  return fault ?? Ok({ type: target });
}

/**
 * Checks a value written into a place of a known type. A narrow integer target
 * lets unsuffixed literals adopt it; every other target keeps the strict rule
 * that a variable's type never changes.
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
  if (!isNarrowInteger(target)) return core.expectType(context, node, target, role);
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
  return checkAdopted(core, context, node, target, role);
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
    `Literal ${value}${name} does not fit ${name}`,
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
 * Checks a numeric literal, folding a suffixed one to its declared width.
 * @param node - The literal node.
 * @returns The typed value or a diagnostic.
 */
export function checkLiteral(node: LiteralNode): Checked {
  if (!Number.isSafeInteger(node.value)) return unsafeLiteral(node.span);
  if (node.suffix !== undefined) return fitWidth(node.value, node.suffix, node.span);
  return Ok({ type: NUMBER });
}

/**
 * Checks unary negation. Negation folds into a directly suffixed literal, so
 * '-128I8' checks the negated value against the width; otherwise the operand
 * adopts the width it demands, defaulting to 'Int'.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The negation node.
 * @returns The typed value or a diagnostic.
 */
export function checkNegation(core: LiteralCore, context: CheckContext, node: UnaryNode): Checked {
  const folded = negatedSuffixedLiteral(node);
  if (folded !== undefined) return folded;
  const target = numericDemand(context, node.operand) ?? NUMBER;
  const checked = checkAdopted(core, context, node.operand, target, "Cannot negate: operand");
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
  if (!Number.isSafeInteger(-operand.value)) return unsafeLiteral(node.span);
  return fitWidth(-operand.value, operand.suffix, node.span);
}
