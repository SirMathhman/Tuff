import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { DeclarationAnnotation, Refinement, StatementNode } from "../../parser/ast.ts";
import type { Result } from "../../result.ts";
import { lookup, type CheckContext, type Range, type VariableInfo } from "../core/context.ts";
import { failCoded } from "../core/shared.ts";
import {
  bare,
  conditionsOf,
  narrowRange,
  typeForAnnotation,
  typeName,
  type Type,
} from "../core/types.ts";
import { isBaseTypeName } from "../../type-names.ts";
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
export function point(value: number): Range {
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
 * @returns The width's range, narrowed by the type's condition, or undefined.
 */
export function typeRange(type: Type | undefined): Range | undefined {
  const bounds = type && narrowRange(type);
  if (!type || !bounds) return undefined;
  return conditionsOf(type).reduce(narrowBy, { lo: bounds[0], hi: bounds[1], holes: [] });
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
 * Finds what a checked expression evaluates to: the constant it folds to — a
 * written-in-place constant, an immutable binding whose initializer folded, or
 * an expression built from those — or else the range its checked value carries.
 * A fold is exact proof of the value; the carried range stands in when nothing
 * folds, since a mutable or unfolded read may hold anything its type allows.
 * @param context - The checking context.
 * @param node - The expression.
 * @param carried - The range its checked value carries, if any.
 * @returns The range, or undefined when nothing is known.
 */
export function known(
  context: CheckContext,
  node: StatementNode,
  carried: Range | undefined,
): Range | undefined {
  const constant = constantValue(context, node);
  if (constant !== undefined) return point(constant);
  return carried;
}

/**
 * Finds the range of a value as it is evaluated, for an expression that
 * combines no other ranges: a constant, a variable read under the guards
 * standing now, or anything else bounded by the type it was read at.
 * @param context - The checking context.
 * @param node - The expression.
 * @param type - Its type, with the condition of the place it was read from.
 * @returns The range, or undefined when the value is not an integer.
 */
export function evaluatedRange(
  context: CheckContext,
  node: StatementNode,
  type: Type,
): Range | undefined {
  if (narrowRange(type) === undefined) return undefined;
  const constant = known(context, node, undefined);
  if (constant) return constant;
  if (node.kind !== "variableRef") return typeRange(type);
  const found = lookup(context, node.name, node.span);
  return found.ok ? variableRange(context, found.value) : undefined;
}

/**
 * Joins the ranges of two alternative results.
 * @param a - One result's range.
 * @param b - The other's.
 * @returns A range covering both.
 */
export function union(a: Range, b: Range): Range {
  const near = [a.lo - 1, a.hi + 1, b.lo - 1, b.hi + 1, ...a.holes, ...b.holes];
  const holes = near.filter((value) => !contains(a, value) && !contains(b, value));
  return tighten({ lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi), holes });
}

/** A value about to enter a declared place. */
export interface Refined {
  /** The value expression. */
  value: StatementNode;
  /** The place's type, whose condition the value must meet. */
  type: Type;
  /** What the value is used as, for diagnostics. */
  role: string;
  /** The range the checked value carries. */
  range?: Range | undefined;
}

/**
 * Builds the diagnostic for a condition that is not proven.
 * @param refined - The value, place and role.
 * @returns A failed result.
 */
export function unmetRefinement(refined: Refined): Result<never, Diagnostic> {
  const { type, role, value } = refined;
  return failCoded(
    "type.refinement",
    `${role} is not proven to be '${typeName(type)}'`,
    "neither a constant, a declared condition nor an enclosing guard establishes it",
    `use a value that satisfies '${typeName(type)}', or guard it with 'if' first`,
    value.span,
  );
}

/**
 * Rejects a value not proven to meet its place's condition.
 * @param context - The checking context.
 * @param refined - The value, place and role.
 * @returns The diagnostic, or undefined when the place has no condition or it is proven.
 */
export function rejectUnrefined(
  context: CheckContext,
  refined: Refined,
): Result<never, Diagnostic> | undefined {
  const conditions = conditionsOf(refined.type);
  if (conditions.length === 0) return undefined;
  const constant = constantValue(context, refined.value);
  const range =
    constant === undefined ? known(context, refined.value, refined.range) : point(constant);
  const proven = range && conditions.every((condition) => satisfies(range, condition));
  return proven ? undefined : unmetRefinement(refined);
}

/**
 * Rejects a condition written after a type that is not an integer, or one that
 * no value of the width can meet.
 * @param refinements - The conditions, if any were written.
 * @param type - The declared type.
 * @returns The diagnostic, or undefined when the annotation is sound.
 */
export function rejectRefinedType(
  refinements: readonly Refinement[] | undefined,
  type: Type,
): Result<never, Diagnostic> | undefined {
  if (refinements === undefined || refinements.length === 0) return undefined;
  const range = typeRange(bare(type));
  const first = refinements[0]!;
  if (range) {
    // Each condition narrows the values the width leaves; '&' needs one value to meet all.
    const met = refinements.reduce(narrowBy, range);
    if (met.lo <= met.hi) return undefined;
    const written = refinements.map((c) => `${c.operator} ${c.value}`).join(" & ");
    return failCoded(
      "type.refinement",
      `No ${typeName(bare(type))} meets '${written}'`,
      `${typeName(bare(type))} holds values from ${range.lo} to ${range.hi}, and no value meets every condition`,
      "change the conditions or declare a wider integer type",
      first.span,
    );
  }
  return failCoded(
    "type.refinement",
    `A condition cannot follow ${typeName(type)}`,
    "only integer widths can be compared with a constant",
    "remove the condition, or declare an integer width such as 'I32'",
    first.span,
  );
}

/**
 * Rejects every unsound condition an annotation writes, at any depth.
 * @param annotation - The written annotation.
 * @returns The first diagnostic, or undefined when every condition is sound.
 */
export function rejectAnnotationConditions(
  annotation: DeclarationAnnotation,
): Result<never, Diagnostic> | undefined {
  const { slice, tuple, fn, name, refinements } = annotation;
  const nested = slice ? [slice] : (tuple ?? (fn ? [...fn.params, fn.ret] : []));
  for (const part of nested) {
    const unsound = rejectAnnotationConditions(part);
    if (unsound) return unsound;
  }
  if (refinements === undefined) return undefined;
  const type: Type = isBaseTypeName(name) ? typeForAnnotation([], name) : { kind: "struct", name };
  return rejectRefinedType(refinements, type);
}
