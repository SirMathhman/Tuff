import { Ok, type Result } from "../../result.ts";
import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import { INTEGER_RANGES, isFloatTypeName, type IntegerTypeName } from "../../type-names.ts";
import type {
  AstNode,
  CallNode,
  FieldAccessNode,
  IndexNode,
  LiteralNode,
  StatementNode,
  TupleAccessNode,
} from "../../parser/ast.ts";
import type { CheckContext, Scope } from "../core/context.ts";
import { ARITHMETIC_OPERATORS, constantValue } from "../proofs/constants.ts";
import {
  DEFAULT_FLOAT,
  FLOAT_TYPES,
  hasInferred,
  INTEGER_TYPES,
  instantiateField,
  isFloatScalar,
  isNumeric,
  isStringHandle,
  narrowRange,
  STRING_HANDLE,
  DEFAULT_INTEGER,
  sameType,
  typeName,
  type Type,
  bare,
} from "../core/types.ts";
import { fail, failCoded, type Checked, type PlaceValue, type Value } from "../core/shared.ts";
import { point, rejectUnrefined } from "../proofs/ranges.ts";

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
  /** Adopts a compound arithmetic operand — a negation or a nested binary — against the shared target, when the node is one. Injected from the arithmetic module to keep imports acyclic. */
  adoptCompound: (
    context: CheckContext,
    node: AstNode,
    target: Type,
  ) => Result<Value, Diagnostic> | undefined;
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
  const sig = context.declarations.structs.get(found.name);
  if (sig === undefined) return undefined;
  const field = sig.fields.get(node.field);
  if (field === undefined) return undefined;
  // A generic struct's field demand is its instantiated type: the
  // struct value's arguments substitute them into the declared type.
  const instantiated = instantiateField(field.type, sig.node.typeParams ?? [], found.typeArgs);
  return isNumeric(instantiated) ? instantiated : undefined;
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
    (node.kind === "unary" && node.operator === "-") ||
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
 * wrapper already performed on the whole expression. A compound operand — a
 * negation or a nested arithmetic binary — adopts through the arithmetic
 * module, injected via the core callbacks to keep imports acyclic.
 * @param core - The core checker callbacks.
 * @param context - The checking context.
 * @param node - The operand expression.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @param role - What the operand is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
export function adoptOperand(
  core: LiteralCore,
  context: CheckContext,
  node: AstNode,
  target: Type,
  role: string,
): Result<Value, Diagnostic> {
  if (node.kind === "literal" && node.suffix === undefined) {
    return adoptUnsuffixedLiteral(node, target, role);
  }
  const compound = core.adoptCompound(context, node, target);
  if (compound !== undefined) return compound;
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
