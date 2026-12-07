import { Ok, type Result } from "../result.ts";
import type { Diagnostic, SourceSpan } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import { INTEGER_RANGES, type BaseTypeName, type IntegerTypeName } from "../type-names.ts";
import type {
  AssignNode,
  AstNode,
  BinaryNode,
  CompoundAssignNode,
  DerefAssignNode,
  DerefNode,
  IfNode,
  IsTypeNode,
  ProgramNode,
  RefNode,
  Sequence,
  StatementNode,
  TypePointerLevel,
  VariableDeclNode,
  WhileNode,
} from "../parser/ast.ts";
import { createContext, emit, link, lookup, newBlock, newLocal } from "./context.ts";
import type { CheckContext, Scope, VariableInfo } from "./context.ts";
import type { FlowGraph, Place } from "./ir.ts";
import {
  BOOL,
  INTEGER_TYPES,
  NUMBER,
  isNarrowInteger,
  isNumeric,
  sameType,
  scalarForName,
  typeName,
  UNIT,
  type Type,
} from "./types.ts";
import { checkMatch } from "./match.ts";
import { fail, type Checked, type Value } from "./shared.ts";

/** The arithmetic operators, whose operands share one numeric type. */
const ARITHMETIC_OPERATORS = ["+", "-", "*", "/", "%"];

/** The outcome of checking a variable or dereference path. */
interface PlaceValue {
  /** The location named. */
  place: Place;
  /** The type stored there. */
  type: Type;
  /** Whether the location may be written through this path. */
  writable: boolean;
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
 * Resolves the static type of a variable or dereference place expression
 * without emitting instructions: unknown names yield undefined, and each
 * dereference peels one reference layer off the base type.
 * @param context - The checking context.
 * @param node - The place expression.
 * @returns The underlying type, or undefined when it cannot be resolved.
 */
function peekPlaceType(context: CheckContext, node: AstNode): Type | undefined {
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
 * Finds the narrow integer type an expression subtree explicitly demands:
 * suffixed literals declare it directly, and reads of narrow-typed places
 * carry it along.
 * @param context - The checking context.
 * @param node - The expression subtree to scan.
 * @returns The demanded narrow integer type, or undefined.
 */
function numericDemand(context: CheckContext, node: AstNode): Type | undefined {
  switch (node.kind) {
    case "literal":
      return node.suffix === undefined ? undefined : INTEGER_TYPES[node.suffix];
    case "variableRef":
    case "deref": {
      const found = peekPlaceType(context, node);
      return found !== undefined && isNarrowInteger(found) ? found : undefined;
    }
    case "unary":
      return numericDemand(context, node.operand);
    case "binary":
      return numericDemand(context, node.left) ?? numericDemand(context, node.right);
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
function collectDemands(context: CheckContext, sides: readonly AstNode[]): Type[] {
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
function incompatibleWidths(
  first: Type,
  second: Type,
  span: SourceSpan,
): Result<never, Diagnostic> {
  return fail(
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
function adoptable(node: AstNode): boolean {
  return (
    (node.kind === "literal" && node.suffix === undefined) ||
    node.kind === "unary" ||
    (node.kind === "binary" && ARITHMETIC_OPERATORS.includes(node.operator))
  );
}

/**
 * Checks an operand of a unified numeric operation so that unsuffixed literals
 * adopt the operation's shared numeric type. Purely numeric syntax adopts
 * recursively; every other shape is checked on its own and validated against
 * the target.
 * @param context - The checking context.
 * @param node - The operand expression.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @param role - What the operand is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
function checkAdopted(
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
    // Recursive descent replaces the checkNode call, so it tracks the depth budget itself.
    if (!depthEnter(context.budget)) return tooDeep(node.span);
    const value =
      node.kind === "unary"
        ? checkAdopted(context, node.operand, target, `Operand of '-'`)
        : checkBinaryPair(context, node, target);
    depthExit(context.budget);
    return value;
  }
  const value = checkNode(context, node);
  if (!value.ok || sameType(value.value.type, target)) return value;
  return fail(
    `${role} has type ${typeName(value.value.type)}`,
    `it must be ${typeName(target)}`,
    `use a ${typeName(target)} expression`,
    node.span,
  );
}

/**
 * Checks a value written into a place of a known type. A narrow integer target
 * lets unsuffixed literals adopt it; every other target keeps the strict rule
 * that a variable's type never changes.
 * @param context - The checking context.
 * @param node - The value expression.
 * @param target - The target place's static type.
 * @param role - What the value is used as, for diagnostics.
 * @returns The checked value or a diagnostic.
 */
function checkAssigned(
  context: CheckContext,
  node: AstNode,
  target: Type,
  role: string,
): Result<Value, Diagnostic> {
  if (!isNarrowInteger(target)) return expectType(context, node, target, role);
  const demand = numericDemand(context, node);
  if (demand !== undefined && !sameType(demand, target)) {
    return fail(
      `${role} demands ${typeName(demand)}, but the target holds ${typeName(target)}`,
      "a variable's type never changes and widths do not convert implicitly",
      `suffix every literal with '${typeName(target)}', or assign a value already of ${typeName(target)}`,
      node.span,
    );
  }
  return checkAdopted(context, node, target, role);
}

/**
 * Checks both operands of an arithmetic binary against their shared numeric
 * type, producing that type as the operation's result.
 * @param context - The checking context.
 * @param node - The binary node.
 * @param target - The shared numeric type unsuffixed literals adopt.
 * @returns The checked pair's result or a diagnostic.
 */
function checkBinaryPair(
  context: CheckContext,
  node: BinaryNode,
  target: Type,
): Result<Value, Diagnostic> {
  const left = checkAdopted(context, node.left, target, `Left operand of '${node.operator}'`);
  if (!left.ok) return left;
  const right = checkAdopted(context, node.right, target, `Right operand of '${node.operator}'`);
  return right.ok ? Ok({ type: target }) : right;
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
    return checkBinaryPair(context, node, first ?? NUMBER);
  }

  const checkSide = (side: AstNode): Checked =>
    first !== undefined && adoptable(side)
      ? checkAdopted(context, side, first, `Operand of '${operator}'`)
      : checkOperand(context, side);
  const left = checkSide(node.left);
  if (!left.ok) return left;
  const right = checkSide(node.right);
  if (!right.ok) return right;
  const a = left.value.type;
  const b = right.value.type;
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
 * Tests whether a static type matches an 'is' type name exactly: each pointer
 * level must agree with one reference layer, mutability included, and the base
 * name must name the innermost scalar.
 * @param type - The operand's static type.
 * @param pointers - The pointer levels written before the base name.
 * @param name - The base type name.
 * @returns True when the type matches the name exactly.
 */
function matchesTypeName(type: Type, pointers: TypePointerLevel[], name: BaseTypeName): boolean {
  let current: Type = type;
  for (const level of pointers) {
    if (current.kind !== "ref" || current.mutable !== level.mutable) return false;
    current = current.inner;
  }
  return current.kind === scalarForName(name);
}

/**
 * Checks an 'is' type test. The result is folded statically: the checker decides
 * it once and the evaluator consumes it, because runtime values carry no type
 * information. The operand is inspected without being moved, like a comparison
 * operand.
 * @param context - The checking context.
 * @param node - The is-type node.
 * @returns A bool value carrying the folded result on the node.
 */
function checkIsType(context: CheckContext, node: IsTypeNode): Checked {
  const operand = checkOperand(context, node.operand);
  if (!operand.ok) return operand;
  node.result = matchesTypeName(operand.value.type, node.pointers, node.name);
  const { temp } = operand.value;
  if (temp !== undefined) {
    emit(context, {
      kind: "access",
      place: { local: temp, derefs: 0 },
      write: false,
      span: node.span,
    });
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
  const value = checkAssigned(context, node.value, type, `Value assigned to '${node.name}'`);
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
  const found =
    target.kind === "deref" ? writableDeref(context, target) : checkPlace(context, target);
  if (!found.ok) return found;
  const { place, type } = found.value;
  if (!isNumeric(type)) {
    return fail(
      "Compound assignment requires numeric operands",
      `the target has type ${typeName(type)}`,
      "use it only on numbers",
      target.span,
    );
  }
  const value = checkAssigned(context, node.value, type, `Right side of '${node.operator}='`);
  if (!value.ok) return value;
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
  const target = writableDeref(context, node.target);
  if (!target.ok) return target;
  const { place, type } = target.value;
  const value = checkAssigned(context, node.value, type, "Value stored through a reference");
  if (!value.ok) return value;
  emit(context, { kind: "store", dest: place, src: value.value.temp, span: node.span });
  return Ok({ type: UNIT });
}

/**
 * Checks that a literal value fits its declared width, folding it to that type.
 * @param value - The literal's magnitude after any negation is applied.
 * @param name - The suffixed width the literal declares.
 * @param span - Where the literal is written.
 * @returns The typed value or an out-of-range diagnostic.
 */
function fitWidth(value: number, name: IntegerTypeName, span: SourceSpan): Checked {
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
function unsafeLiteral(span: SourceSpan): Result<never, Diagnostic> {
  return fail(
    "Integer literal out of range",
    `its magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
    "use a smaller number",
    span,
  );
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
    case "literal": {
      if (!Number.isSafeInteger(node.value)) return unsafeLiteral(node.span);
      if (node.suffix !== undefined) return fitWidth(node.value, node.suffix, node.span);
      return Ok({ type: NUMBER });
    }
    case "booleanLiteral":
      return Ok({ type: BOOL });
    case "unary": {
      // Negation folds into a directly suffixed literal, so '-128I8' is one value.
      if (node.operand.kind === "literal" && node.operand.suffix !== undefined) {
        if (!Number.isSafeInteger(-node.operand.value)) return unsafeLiteral(node.span);
        return fitWidth(-node.operand.value, node.operand.suffix, node.span);
      }
      const target = numericDemand(context, node.operand) ?? NUMBER;
      const operand = checkAdopted(context, node.operand, target, "Cannot negate: operand");
      return operand.ok ? Ok({ type: target }) : operand;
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
      return checkMatch(context, node, checkNode);
    case "isType":
      return checkIsType(context, node);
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
