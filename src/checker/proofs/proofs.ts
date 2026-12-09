import type { Diagnostic, SourceSpan } from "../../diagnostic/diagnostic.ts";
import type { AstNode, ComparisonOperator, StatementNode } from "../../parser/ast.ts";
import type { Result } from "../../result.ts";
import {
  lookup,
  type CheckContext,
  type Fact,
  type Range,
  type VariableInfo,
} from "../core/context.ts";
import { failCoded } from "../core/shared.ts";
import { narrowRange, typeName, type Type } from "../core/types.ts";
import { constantValue } from "./constants.ts";
import { combine, contains, known, variableRange, writtenInPlace } from "./ranges.ts";
import { writtenNames } from "./writes.ts";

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
 * Rejects a '/' or '%' whose divisor is the constant zero or is not proven
 * nonzero: a nonzero folded constant, a variable inside 'if (name != 0)', or
 * a known range that excludes zero is proof.
 * @param context - The checking context.
 * @param operator - The '/' or '%' operator the operation uses.
 * @param divisor - The right side of the operation.
 * @param span - Where the operation is written.
 * @param carried - The range the divisor's checked value carries.
 * @returns The fault's diagnostic, or undefined when the divisor is proven.
 */
export function rejectUnprovenDivisor(
  context: CheckContext,
  operator: "/" | "%",
  divisor: AstNode,
  span: SourceSpan,
  carried: Range | undefined,
): Result<never, Diagnostic> | undefined {
  const folded = constantValue(context, divisor);
  if (folded === 0) return constantZeroDivisor(operator, span);
  if (folded !== undefined && writtenInPlace(divisor)) return undefined;
  if (divisor.kind === "variableRef") {
    const found = lookup(context, divisor.name, divisor.span);
    if (!found.ok) return found;
    if (holds(context, { op: "nonzero", left: found.value })) return undefined;
  }
  const range = known(context, divisor, carried);
  if (range && !contains(range, 0)) return undefined;
  const name = divisor.kind === "variableRef" ? divisor.name : "divisor";
  return failCoded(
    "type.divisionByZero",
    `${operator === "/" ? "Division" : "Modulo"} by zero is not ruled out`,
    `the right side of '${operator}' is not proven to be nonzero`,
    `bind the divisor to a variable and guard the operation with 'if (${name} != 0)'`,
    span,
  );
}

/**
 * Resolves an operand a guard can name: a variable, or a constant — written
 * in place or folded through immutable lets.
 * @param context - The checking context.
 * @param node - The operand.
 * @returns The variable or constant, or undefined for any other expression.
 */
export function operand(context: CheckContext, node: AstNode): VariableInfo | number | undefined {
  const folded = constantValue(context, node);
  if (folded !== undefined) return folded;
  if (node.kind !== "variableRef") return undefined;
  const found = lookup(context, node.name, node.span);
  return found.ok ? found.value : undefined;
}

/**
 * Finds the least value an operand is known to hold.
 * @param context - The checking context.
 * @param value - The operand.
 * @returns Its constant, a non-negative lower bound from its range, or undefined.
 */
function knownFloor(context: CheckContext, value: VariableInfo | number): number | undefined {
  if (typeof value === "number") return value;
  if (value.constant !== undefined) return value.constant;
  const lo = variableRange(context, value)?.lo;
  return lo !== undefined && lo >= 0 ? lo : undefined;
}

/**
 * Tests whether a fact is currently established.
 * @param context - The checking context.
 * @param fact - The fact sought.
 * @returns True when an enclosing guard established it and no write undid it.
 */
export function holds(context: CheckContext, fact: Fact): boolean {
  return [...context.position.facts].some(
    (known) => known.op === fact.op && known.left === fact.left && known.right === fact.right,
  );
}

/**
 * Tests whether an operand is known to be above zero.
 * @param context - The checking context.
 * @param value - The operand.
 * @returns True for a positive constant, or a nonzero-guarded unsigned value.
 */
function knownPositive(context: CheckContext, value: VariableInfo | number): boolean {
  const floor = knownFloor(context, value);
  if (floor === undefined) return false;
  return floor > 0 || (floor === 0 && holds(context, { op: "nonzero", left: value }));
}

/**
 * Recognizes the bound side of a mirrored guard once its limit is written as
 * 'max<T>()' or 'min<T>()' of the compared width.
 * @param context - The checking context.
 * @param left - The compared operand.
 * @param comparison - The guard's '<=' or '>='.
 * @param bound - The other side of the comparison.
 * @returns The fact the guard establishes, or undefined.
 */
function boundFact(
  context: CheckContext,
  left: VariableInfo | number,
  comparison: "<=" | ">=",
  bound: StatementNode,
): Fact | undefined {
  if (bound.kind !== "binary" || !writtenInPlace(bound.left)) return undefined;
  const right = operand(context, bound.right);
  if (right === undefined) return undefined;
  const variable = typeof left === "number" ? right : left;
  if (typeof variable === "number") return undefined;
  const range = narrowRange(variable.type);
  const limit = comparison === "<=" ? range?.[1] : range?.[0];
  if (limit === undefined || constantValue(context, bound.left) !== limit) return undefined;
  if (comparison === ">=") return differenceFact(context, bound.operator, left, right);
  if (bound.operator === "/") return productFact(context, left, right);
  return sumFact(context, bound.operator, left, right);
}

/**
 * Reads 'a >= min<T>() + b' as proof of 'a - b'.
 * @param context - The checking context.
 * @param operator - The bound's operator.
 * @param left - The operand 'a'.
 * @param right - The operand 'b', which must not be negative.
 * @returns The fact, or undefined.
 */
function differenceFact(
  context: CheckContext,
  operator: string,
  left: VariableInfo | number,
  right: VariableInfo | number,
): Fact | undefined {
  const safe = operator === "+" && (knownFloor(context, right) ?? -1) >= 0;
  return safe ? { op: "-", left, right } : undefined;
}

/**
 * Reads 'a <= max<T>() - b' as proof of 'a + b'.
 * @param context - The checking context.
 * @param operator - The bound's operator.
 * @param left - The operand 'a'.
 * @param right - The operand 'b', which must not be negative.
 * @returns The fact, or undefined.
 */
function sumFact(
  context: CheckContext,
  operator: string,
  left: VariableInfo | number,
  right: VariableInfo | number,
): Fact | undefined {
  const safe = operator === "-" && (knownFloor(context, right) ?? -1) >= 0;
  return safe ? { op: "+", left, right } : undefined;
}

/**
 * Reads 'a <= max<T>() / b' as proof of 'a * b'.
 * @param context - The checking context.
 * @param left - The operand 'a', which must not be negative.
 * @param right - The operand 'b', which must be positive.
 * @returns The fact, or undefined.
 */
function productFact(
  context: CheckContext,
  left: VariableInfo | number,
  right: VariableInfo | number,
): Fact | undefined {
  const safe = (knownFloor(context, left) ?? -1) >= 0 && knownPositive(context, right);
  return safe ? { op: "*", left, right } : undefined;
}

/**
 * Narrows a binary operator to a comparison.
 * @param operator - The operator.
 * @returns The comparison, or undefined for arithmetic.
 */
function comparisonOf(operator: string): ComparisonOperator | undefined {
  const comparisons: ComparisonOperator[] = ["==", "!=", "<", "<=", ">", ">="];
  return comparisons.find((known) => known === operator);
}

/**
 * Records what a comparison of a variable with a constant says about its range.
 * @param context - The checking context.
 * @param condition - The if's condition.
 * @returns The range fact, or nothing.
 */
function rangeFacts(context: CheckContext, condition: StatementNode): Fact[] {
  if (condition.kind !== "binary") return [];
  const left = operand(context, condition.left);
  const value = comparedValue(context, condition.right);
  const operator = comparisonOf(condition.operator);
  if (typeof left !== "object" || value === undefined || operator === undefined) return [];
  return [{ op: "range", left, condition: { operator, value, span: condition.span } }];
}

/**
 * Finds the number a guard compares against: a constant — written in place or
 * folded through immutable lets — or the length of an array, which its type
 * fixes.
 * @param context - The checking context.
 * @param node - The right side of the comparison.
 * @returns The number, or undefined.
 */
function comparedValue(context: CheckContext, node: AstNode): number | undefined {
  const folded = constantValue(context, node);
  return folded !== undefined ? folded : arrayLength(context, node);
}

/**
 * Reads 'xs.length' for an array variable, whose length is part of its type.
 * @param context - The checking context.
 * @param node - The expression.
 * @returns The array's length, or undefined for any other expression.
 */
function arrayLength(context: CheckContext, node: AstNode): number | undefined {
  if (node.kind !== "fieldAccess" || node.field !== "length") return undefined;
  const named = lengthOwner(context, node.target);
  return named?.type.kind === "array" ? named.type.length : undefined;
}

/**
 * Resolves the variable a '.length' read names.
 * @param context - The checking context.
 * @param node - The base of the read.
 * @returns The variable, or undefined when the base is not a variable.
 */
export function lengthOwner(context: CheckContext, node: AstNode): VariableInfo | undefined {
  if (node.kind !== "variableRef") return undefined;
  const found = lookup(context, node.name, node.span);
  return found.ok ? found.value : undefined;
}

/**
 * Records that a guard 'i < s.length' proves an index under a slice's length.
 * @param context - The checking context.
 * @param condition - The if's condition.
 * @returns The 'below' fact, or nothing.
 */
function belowFacts(context: CheckContext, condition: StatementNode): Fact[] {
  if (condition.kind !== "binary" || condition.operator !== "<") return [];
  const index = operand(context, condition.left);
  const slice = sliceOwner(context, condition.right);
  return index !== undefined && slice !== undefined
    ? [{ op: "below", left: index, right: slice }]
    : [];
}

/**
 * Resolves the slice variable a 's.length' read names.
 * @param context - The checking context.
 * @param node - The right side of the comparison.
 * @returns The slice variable, or undefined.
 */
function sliceOwner(context: CheckContext, node: AstNode): VariableInfo | undefined {
  if (node.kind !== "fieldAccess" || node.field !== "length") return undefined;
  const named = lengthOwner(context, node.target);
  return named?.type.kind === "slice" ? named : undefined;
}

/**
 * Finds the mirrored guard a condition writes.
 * @param context - The checking context.
 * @param condition - The if's condition.
 * @returns The facts established, possibly none.
 */
function patternFacts(context: CheckContext, condition: StatementNode): Fact[] {
  if (condition.kind !== "binary") return [];
  const { operator } = condition;
  const left = operand(context, condition.left);
  if (left === undefined) return [];
  if (operator === "<=" || operator === ">=") {
    const fact = boundFact(context, left, operator, condition.right);
    return fact ? [fact] : [];
  }
  // The constant side folds whether written in place or bound to an immutable
  // let; only a fold to zero establishes the nonzero fact.
  if (operator !== "!=" || typeof left === "number") return [];
  const against = constantValue(context, condition.right);
  return against === 0 ? [{ op: "nonzero", left }] : [];
}

/**
 * Finds what an 'if' condition proves inside its then-branch: the range a
 * comparison with a constant leaves, and the mirrored overflow guards.
 * @param context - The checking context.
 * @param condition - The if's condition.
 * @returns The facts established, possibly none.
 */
export function guardFacts(context: CheckContext, condition: StatementNode): Fact[] {
  return [
    ...rangeFacts(context, condition),
    ...patternFacts(context, condition),
    ...belowFacts(context, condition),
  ];
}

/**
 * Drops every fact that mentions a variable, because it is about to change.
 * @param context - The checking context.
 * @param variable - The variable being assigned or mutably borrowed.
 */
export function forget(context: CheckContext, variable: VariableInfo): void {
  for (const fact of context.position.facts) {
    if (fact.left === variable || fact.right === variable) context.position.facts.delete(fact);
  }
}

/**
 * Drops the facts a loop could invalidate: a later iteration runs after every
 * write in the loop, so none of those variables stays proven inside it.
 * @param context - The checking context.
 * @param loop - The loop about to be checked.
 */
export function forgetWritten(context: CheckContext, loop: StatementNode): void {
  for (const name of writtenNames(loop)) {
    const found = lookup(context, name, loop.span);
    if (found.ok) forget(context, found.value);
  }
}

/** An arithmetic operation that can leave its width's range. */
export interface Overflowable {
  /** The operator; 'neg' is unary negation. */
  op: "+" | "-" | "*" | "neg";
  /** The left, or only, operand. */
  left: AstNode;
  /** The right operand of a binary operation. */
  right?: AstNode;
  /** The range the left operand's value carries. */
  leftRange?: Range | undefined;
  /** The range the right operand's value carries. */
  rightRange?: Range | undefined;
  /** The width the operation computes in. */
  type: Type;
  /** Where the operation is written. */
  span: SourceSpan;
}

/**
 * Tests whether an operation is a bound a guard computes: 'max<T>() - b' or
 * 'min<T>() + b' with 'b' not negative cannot leave the width.
 * @param context - The checking context.
 * @param operation - The operation.
 * @param range - The width's bounds.
 * @returns True when the operation is such a bound.
 */
function isSafeBound(
  context: CheckContext,
  operation: Overflowable,
  range: readonly [number, number],
): boolean {
  const { op, left, right } = operation;
  if (right === undefined || !writtenInPlace(left) || (op !== "+" && op !== "-")) return false;
  const value = operand(context, right);
  if (value === undefined || (knownFloor(context, value) ?? -1) < 0) return false;
  return constantValue(context, left) === (op === "-" ? range[1] : range[0]);
}

/**
 * Tests whether the operands' ranges keep an operation inside its width.
 * @param context - The checking context.
 * @param operation - The operation.
 * @param bounds - The width's bounds.
 * @returns True when every possible result fits.
 */
function fitsByRange(
  context: CheckContext,
  operation: Overflowable,
  bounds: readonly [number, number],
): boolean {
  const { op, left, right } = operation;
  const first = known(context, left, operation.leftRange);
  const second = right && known(context, right, operation.rightRange);
  if (first === undefined) return false;
  const zero = { lo: 0, hi: 0, holes: [] };
  const result = op === "neg" ? combine("-", zero, first) : second && combine(op, first, second);
  return result !== undefined && result.lo >= bounds[0] && result.hi <= bounds[1];
}

/**
 * Tests whether a guard places a variable below some slice's length.
 * @param context - The checking context.
 * @param value - The variable.
 * @returns True when a 'below' fact about it is established.
 */
function belowSomeSlice(context: CheckContext, value: VariableInfo | number): boolean {
  return [...context.position.facts].some((known) => known.op === "below" && known.left === value);
}

/**
 * Rejects arithmetic that is not proven to stay inside its width: it must fold
 * wholly from constants, compute a guard's bound, or sit inside the mirrored
 * guard.
 * @param context - The checking context.
 * @param operation - The operation.
 * @returns The diagnostic, or undefined when the operation is proven.
 */
export function rejectUnprovenOverflow(
  context: CheckContext,
  operation: Overflowable,
): Result<never, Diagnostic> | undefined {
  const { op, left, right, type, span } = operation;
  const range = narrowRange(type);
  if (range === undefined) return undefined;
  if (writtenInPlace(left) && (right === undefined || writtenInPlace(right))) return undefined;
  if (isSafeBound(context, operation, range)) return undefined;
  if (fitsByRange(context, operation, range)) return undefined;
  const first = operand(context, left);
  const second = right === undefined ? undefined : operand(context, right);
  const named = first !== undefined && (right === undefined || second !== undefined);
  if (named && holds(context, { op, left: first, right: second })) return undefined;
  // A USize known below a slice's length plus one stays inside USize, since
  // every length does.
  if (op === "+" && type.kind === "usize" && first !== undefined && right !== undefined) {
    if (constantValue(context, right) === 1 && belowSomeSlice(context, first)) return undefined;
  }
  const name = typeName(type);
  const guards = {
    "+": `'if (a <= max<${name}>() - b)' around 'a + b', with 'b' not negative`,
    "-": `'if (a >= min<${name}>() + b)' around 'a - b', with 'b' not negative`,
    "*": `'if (a <= max<${name}>() / b)' around 'a * b', with 'a' not negative and 'b' positive`,
    neg: `'if (a != min<${name}>())' around '-a', with 'a' signed`,
  };
  return failCoded(
    "type.overflow",
    `Overflow of ${name} is not ruled out for '${op === "neg" ? "-" : op}'`,
    "no constant, declared condition or enclosing guard keeps the result inside the width",
    `guard it with ${guards[op]}`,
    span,
  );
}

/**
 * Tests whether a division is the multiplication guard's bound,
 * 'max<T>() / b' with 'b' known positive, whose divisor needs no other proof.
 * @param context - The checking context.
 * @param dividend - The left side of the division.
 * @param divisor - The right side of the division.
 * @param type - The width the division computes in.
 * @returns True when the division is such a bound.
 */
export function isMaxQuotient(
  context: CheckContext,
  dividend: AstNode,
  divisor: AstNode,
  type: Type,
): boolean {
  const value = operand(context, divisor);
  if (value === undefined || !writtenInPlace(dividend)) return false;
  const max = narrowRange(type)?.[1];
  return constantValue(context, dividend) === max && knownPositive(context, value);
}

/**
 * Rejects a signed division that could be 'MIN / -1', the one quotient outside
 * its width. The divisor must be known not to be -1, or the dividend not to be
 * the minimum.
 * @param context - The checking context.
 * @param division - The division's operands, width and position.
 * @returns The diagnostic, or undefined when the quotient fits.
 */
export function rejectQuotientOverflow(
  context: CheckContext,
  division: Omit<Overflowable, "op">,
): Result<never, Diagnostic> | undefined {
  const { left, right, type, span } = division;
  const min = narrowRange(type)?.[0];
  if (min === undefined || min === 0 || right === undefined) return undefined;
  const divisor = operand(context, right);
  const constant = constantValue(context, right);
  if (constant !== undefined && constant !== -1) return undefined;
  if (divisor !== undefined && (knownFloor(context, divisor) ?? -1) >= 0) return undefined;
  const dividend = operand(context, left);
  if (typeof dividend === "number" && dividend !== min) return undefined;
  const excluded = (node: AstNode, carried: Range | undefined, value: number): boolean => {
    const range = known(context, node, carried);
    return range !== undefined && !contains(range, value);
  };
  if (excluded(right, division.rightRange, -1) || excluded(left, division.leftRange, min)) {
    return undefined;
  }
  const name = typeName(type);
  return failCoded(
    "type.overflow",
    `Overflow of ${name} is not ruled out for '/'`,
    `'min<${name}>() / -1' does not fit, and neither operand is proven to avoid it`,
    `guard it with 'if (b >= 0)' for the divisor 'b', or 'if (a != min<${name}>())' for the dividend 'a'`,
    span,
  );
}
