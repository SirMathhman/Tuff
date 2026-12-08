import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { Refinement, StatementNode } from "../../parser/ast.ts";
import type { Result } from "../../result.ts";
import { lookup, type CheckContext, type Range, type VariableInfo } from "../core/context.ts";
import { failCoded } from "../core/shared.ts";
import { narrowRange, typeName, type Type } from "../core/types.ts";
import { ARITHMETIC_OPERATORS, constantValue } from "./constants.ts";

/**
 * Tests whether an expression is written purely from literals, so its value is
 * visible where it stands.
 * @param node - The expression.
 * @returns Whether no part of it reads anything.
 */
export function writtenInPlace(node: StatementNode): boolean {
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
 * Builds the range holding exactly one value.
 * @param value - The value.
 * @returns The range.
 */
function point(value: number): Range {
  return { lo: value, hi: value, holes: [] };
}

/**
 * Tests whether a range admits a value.
 * @param range - The range.
 * @param value - The value.
 * @returns True when the value lies inside the bounds and is not a hole.
 */
export function contains(range: Range, value: number): boolean {
  return value >= range.lo && value <= range.hi && !range.holes.includes(value);
}

/**
 * Moves the bounds off any holes sitting on them.
 * @param range - The range.
 * @returns The same set of values with tight bounds.
 */
function tighten(range: Range): Range {
  let { lo, hi } = range;
  while (lo <= hi && range.holes.includes(lo)) lo++;
  while (hi >= lo && range.holes.includes(hi)) hi--;
  return { lo, hi, holes: range.holes.filter((hole) => hole > lo && hole < hi) };
}

/**
 * Narrows a range to the values that also meet a condition.
 * @param range - The range.
 * @param condition - A comparison against a constant.
 * @returns The narrowed range.
 */
function narrowBy(range: Range, condition: Refinement): Range {
  const { operator, value } = condition;
  let { lo, hi } = range;
  const holes = [...range.holes];
  if (operator === "==") [lo, hi] = [Math.max(lo, value), Math.min(hi, value)];
  if (operator === "<") hi = Math.min(hi, value - 1);
  if (operator === "<=") hi = Math.min(hi, value);
  if (operator === ">") lo = Math.max(lo, value + 1);
  if (operator === ">=") lo = Math.max(lo, value);
  if (operator === "!=") holes.push(value);
  return tighten({ lo, hi, holes });
}

/**
 * Tests whether every value of a range meets a condition.
 * @param range - The range.
 * @param condition - A comparison against a constant.
 * @returns True when the condition is proven.
 */
export function satisfies(range: Range, condition: Refinement): boolean {
  const { operator, value } = condition;
  if (operator === "==") return range.lo === value && range.hi === value;
  if (operator === "!=") return !contains(range, value);
  if (operator === "<") return range.hi < value;
  if (operator === "<=") return range.hi <= value;
  if (operator === ">") return range.lo > value;
  return range.lo >= value;
}

/**
 * Builds the range of a type, or of nothing for a type that is not an integer.
 * @param type - The type, when known.
 * @returns The width's full range, or undefined.
 */
function typeRange(type: Type | undefined): Range | undefined {
  const bounds = type && narrowRange(type);
  return bounds && { lo: bounds[0], hi: bounds[1], holes: [] };
}

/**
 * Finds what a variable may hold: its width, narrowed by its declared condition
 * and by every enclosing guard still standing. Its initializer is not
 * consulted.
 * @param context - The checking context.
 * @param variable - The variable.
 * @returns The range, or undefined for a variable that is not an integer.
 */
export function variableRange(context: CheckContext, variable: VariableInfo): Range | undefined {
  let range = typeRange(variable.type);
  if (range === undefined) return undefined;
  if (variable.refinement) range = narrowBy(range, variable.refinement);
  for (const fact of context.position.facts) {
    if (fact.left === variable && fact.condition) range = narrowBy(range, fact.condition);
  }
  return range;
}

/**
 * Combines two ranges through '+', '-' or '*'.
 * @param operator - The operator.
 * @param left - The left range.
 * @param right - The right range.
 * @returns The bounds every result falls within.
 */
export function combine(operator: "+" | "-" | "*", left: Range, right: Range): Range {
  const apply = (a: number, b: number): number =>
    operator === "+" ? a + b : operator === "-" ? a - b : a * b;
  const corners = [left.lo, left.hi].flatMap((a) => [apply(a, right.lo), apply(a, right.hi)]);
  return { lo: Math.min(...corners), hi: Math.max(...corners), holes: [] };
}

/**
 * Finds what a direct call returns, from the callee's declared result.
 * @param context - The checking context.
 * @param name - The callee's name.
 * @param type - The call's type, when known.
 * @returns The range, or undefined when nothing is known.
 */
function callRange(context: CheckContext, name: string, type?: Type): Range | undefined {
  const sig = context.declarations.functions.get(name);
  const range = typeRange(sig?.ret ?? type);
  const refinement = sig?.node.ret?.refinement;
  return range && refinement ? narrowBy(range, refinement) : range;
}

/**
 * Computes an expression's range from its parts.
 * @param context - The checking context.
 * @param node - The expression.
 * @param type - Its type, when known.
 * @returns The range, or undefined when nothing is known.
 */
function computeRange(
  context: CheckContext,
  node: StatementNode,
  type: Type | undefined,
): Range | undefined {
  const constant = writtenInPlace(node) ? constantValue(context, node) : undefined;
  if (constant !== undefined) return point(constant);
  if (node.kind === "variableRef") {
    const found = lookup(context, node.name, node.span);
    return found.ok ? variableRange(context, found.value) : undefined;
  }
  if (node.kind === "unary") {
    const inner = rangeOf(context, node.operand, type);
    return inner && combine("-", point(0), inner);
  }
  if (node.kind === "binary") {
    const { operator } = node;
    if (operator !== "+" && operator !== "-" && operator !== "*") return typeRange(type);
    const left = rangeOf(context, node.left, type);
    const right = rangeOf(context, node.right, type);
    return left && right ? combine(operator, left, right) : typeRange(type);
  }
  // A variable shadows a function in call position, and promises nothing.
  if (node.kind === "call" && !lookup(context, node.callee, node.span).ok) {
    return callRange(context, node.callee, type);
  }
  return typeRange(type);
}

/**
 * Finds what an expression may evaluate to.
 * @param context - The checking context.
 * @param node - The expression.
 * @param type - Its type, when known.
 * @returns The recorded or computed range, or undefined when nothing is known.
 */
export function rangeOf(
  context: CheckContext,
  node: StatementNode,
  type?: Type,
): Range | undefined {
  // A variable is read as it stands now, so a later write drops what a guard said.
  if (node.kind === "variableRef") return computeRange(context, node, type);
  return context.ranges.get(node) ?? computeRange(context, node, type);
}

/**
 * Joins the ranges of two alternative results.
 * @param a - One result's range.
 * @param b - The other's.
 * @returns A range covering both.
 */
function union(a: Range, b: Range): Range {
  const near = [a.lo - 1, a.hi + 1, b.lo - 1, b.hi + 1, ...a.holes, ...b.holes];
  const holes = near.filter((value) => !contains(a, value) && !contains(b, value));
  return tighten({ lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi), holes });
}

/**
 * Lists the expressions a block, 'if' or 'match' takes its value from.
 * @param node - The node.
 * @returns The result expressions, empty for any other node.
 */
function results(node: StatementNode): StatementNode[] {
  if (node.kind === "block") return node.hasTail ? node.body.slice(-1) : [];
  if (node.kind === "match") return node.arms.map((arm) => arm.body);
  if (node.kind !== "if" || node.alternate === undefined) return [];
  return [node.consequent, node.alternate];
}

/**
 * Records a checked node's range while the scope and guards it was checked
 * under are still in force.
 * @param context - The checking context.
 * @param node - The checked node.
 * @param type - Its type.
 */
export function recordRange(context: CheckContext, node: StatementNode, type: Type): void {
  if (narrowRange(type) === undefined) return;
  const parts = results(node).map((part) => context.ranges.get(part));
  const known = parts.filter((part) => part !== undefined);
  const range =
    known.length > 0 && known.length === parts.length
      ? known.reduce(union)
      : computeRange(context, node, type);
  if (range) context.ranges.set(node, range);
}

/** A value about to enter a place whose type carries a condition. */
export interface Refined {
  /** The value expression. */
  value: StatementNode;
  /** The place's integer type. */
  type: Type;
  /** The condition the place declares. */
  refinement: Refinement;
  /** What the value is used as, for diagnostics. */
  role: string;
}

/**
 * Builds the diagnostic for a condition that is not proven.
 * @param refined - The value, place and role.
 * @returns A failed result.
 */
export function unmetRefinement(refined: Refined): Result<never, Diagnostic> {
  const { type, refinement, role, value } = refined;
  const condition = `${refinement.operator} ${refinement.value}`;
  return failCoded(
    "type.refinement",
    `${role} is not proven to be '${typeName(type)} ${condition}'`,
    "neither a constant, a declared condition nor an enclosing guard establishes it",
    `use a value that satisfies '${condition}', or guard it with 'if' first`,
    value.span,
  );
}

/**
 * Rejects a value not proven to meet its place's condition.
 * @param context - The checking context.
 * @param refined - The value, place and role.
 * @returns The diagnostic, or undefined when the condition is proven.
 */
export function rejectUnrefined(
  context: CheckContext,
  refined: Refined,
): Result<never, Diagnostic> | undefined {
  const constant = constantValue(context, refined.value);
  const range =
    constant === undefined ? rangeOf(context, refined.value, refined.type) : point(constant);
  return range && satisfies(range, refined.refinement) ? undefined : unmetRefinement(refined);
}

/**
 * Rejects a condition written after a type that is not an integer.
 * @param refinement - The condition, if one was written.
 * @param type - The declared type.
 * @returns The diagnostic, or undefined when the annotation is sound.
 */
export function rejectRefinedType(
  refinement: Refinement | undefined,
  type: Type,
): Result<never, Diagnostic> | undefined {
  if (refinement === undefined || narrowRange(type) !== undefined) return undefined;
  return failCoded(
    "type.refinement",
    `A condition cannot follow ${typeName(type)}`,
    "only integer widths can be compared with a constant",
    "remove the condition, or declare an integer width such as 'I32'",
    refinement.span,
  );
}
