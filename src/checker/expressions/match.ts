import { Err, Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { MatchArmNode, MatchNode, PatternNode, StatementNode } from "../../parser/ast.ts";
import type { CheckContext } from "../core/context.ts";
import { emit, newLocal } from "../core/context.ts";
import { hasInferred, isNumeric, joined, typeName, type Type } from "../core/types.ts";
import { union } from "../proofs/ranges.ts";
import type { Range } from "../core/context.ts";
import { deferInference, fail, failCoded, type Checked } from "../core/shared.ts";
import { valueDemand, type LiteralCore } from "./literals.ts";

/** Checks one statement node. Provided by the core checker. */
export type CheckNodeFn = (context: CheckContext, node: StatementNode) => Checked;

/**
 * The static type a pattern matches against, or null for the wildcard.
 * @param pattern - The pattern.
 * @returns 'number', 'bool', 'char', or null when the pattern is '_'.
 */
function patternType(pattern: PatternNode): "number" | "bool" | "char" | null {
  if (pattern.kind === "wildcardPattern") return null;
  if (pattern.isChar === true) return "char";
  return typeof pattern.value === "boolean" ? "bool" : "number";
}

/**
 * Checks that a pattern's literal type agrees with the scrutinee type.
 * @param arm - The arm whose pattern is checked.
 * @param scrutinee - The scrutinee's type.
 * @returns A diagnostic when the pattern cannot match the scrutinee.
 */
function checkPatternType(arm: MatchArmNode, scrutinee: Type): Checked {
  const expected = patternType(arm.pattern);
  if (expected === null) return Ok({ type: scrutinee });
  if (scrutinee.kind === "ref") {
    return fail(
      "Match pattern does not apply to a reference",
      `the scrutinee has type ${typeName(scrutinee)}, but patterns match numbers, booleans, and characters`,
      "match on a number, boolean, or character expression",
      arm.span,
    );
  }
  const matchesKind =
    expected === "bool"
      ? scrutinee.kind === "bool"
      : expected === "char"
        ? scrutinee.kind === "char"
        : isNumeric(scrutinee);
  if (!matchesKind) {
    return failCoded(
      "match.patternTypeMismatch",
      `Match pattern has type ${expected}`,
      `the scrutinee has type ${typeName(scrutinee)}`,
      `use a ${typeName({ kind: expected })} pattern or '_'`,
      arm.span,
    );
  }
  return Ok({ type: scrutinee });
}

/**
 * Checks whether a set of arms covers every value of the scrutinee type. A
 * '_' wildcard always covers; a Bool scrutinee is covered by arms carrying
 * both of its two literal values, in any order. Every other domain — the
 * numeric widths and Char — has values the language does not enumerate, so
 * only a wildcard covers it.
 * @param arms - The match arms.
 * @param scrutineeType - The scrutinee's type.
 * @returns True when every value of the scrutinee type is covered.
 */
function isExhaustive(arms: MatchArmNode[], scrutineeType: Type): boolean {
  if (arms.some((arm) => arm.pattern.kind === "wildcardPattern")) return true;
  if (scrutineeType.kind !== "bool") return false;
  const covered = new Set<boolean>();
  for (const arm of arms) {
    if (arm.pattern.kind === "literalPattern" && typeof arm.pattern.value === "boolean") {
      covered.add(arm.pattern.value);
    }
  }
  return covered.has(true) && covered.has(false);
}

/**
 * Renders a pattern for diagnostics: '_' for the wildcard, the character as
 * written, and any other literal's value. Callers quote the result.
 * @param pattern - The pattern to render.
 * @returns The pattern's text.
 */
function patternText(pattern: PatternNode): string {
  if (pattern.kind === "wildcardPattern") return "_";
  if (pattern.isChar === true && typeof pattern.value === "number") {
    return String.fromCodePoint(pattern.value);
  }
  return String(pattern.value);
}

/**
 * Builds the key a pattern is deduplicated by: the wildcard is its own key, a
 * character keys under 'char:' at its code point, and a boolean and a number
 * never collide even at the same value.
 * @param pattern - The pattern to key.
 * @returns The pattern's deduplication key.
 */
function patternKey(pattern: PatternNode): string {
  if (pattern.kind === "wildcardPattern") return "_";
  if (pattern.isChar === true) return `char:${pattern.value}`;
  return typeof pattern.value === "boolean" ? `bool:${pattern.value}` : `num:${pattern.value}`;
}

/**
 * Checks that an arm can still match: an earlier arm carrying the same
 * pattern duplicates it, and any arm after a wildcard arm can never run.
 * Both are diagnostics, never silent, because the duplicated arm is dead
 * code the reader cannot see.
 * @param arm - The arm whose pattern is checked.
 * @param seen - The pattern keys of the arms before this one, '_' included.
 * @returns Success or the arm's diagnostic.
 */
function checkArmCoverage(arm: MatchArmNode, seen: Set<string>): Result<void, Diagnostic> {
  const key = patternKey(arm.pattern);
  if (seen.has(key)) {
    return failCoded(
      "match.duplicateArm",
      `Duplicate match arm for '${patternText(arm.pattern)}'`,
      `an earlier arm already carries the pattern '${patternText(arm.pattern)}', so this arm can never match`,
      "remove this arm, or change its pattern so every arm is distinct",
      arm.span,
    );
  }
  if (seen.has("_")) {
    return failCoded(
      "match.unreachableArm",
      `Unreachable match arm for '${patternText(arm.pattern)}'`,
      "the earlier '_' arm matches every value, so this arm can never match",
      "remove this arm, or move it before the wildcard arm",
      arm.span,
    );
  }
  return Ok(undefined);
}

/**
 * Checks one arm's pattern against the scrutinee. Inside an inference window
 * a placeholder scrutinee defers the whole match until inference pins it.
 * @param context - The checking context.
 * @param arm - The arm whose pattern is checked.
 * @param scrutineeType - The scrutinee's type.
 * @returns The checked arm value or a diagnostic.
 */
function checkArmPattern(context: CheckContext, arm: MatchArmNode, scrutineeType: Type): Checked {
  const patternCheck = checkPatternType(arm, scrutineeType);
  if (!patternCheck.ok && context.position.inferring && hasInferred(scrutineeType)) {
    return deferInference();
  }
  return patternCheck;
}

/**
 * Unifies one arm's result type with the match's running result type: arms
 * must share a type, and inside an inference window a pinned arm absorbs a
 * placeholder while two differing placeholders defer instead of failing.
 * @param context - The checking context.
 * @param resultType - The running result type from the earlier arms.
 * @param type - The arm's result type.
 * @param arm - The arm whose body produced the type.
 * @returns The unified result type, or a diagnostic.
 */
function unifyArmType(
  context: CheckContext,
  resultType: Type,
  type: Type,
  arm: MatchArmNode,
): Result<Type, Diagnostic> {
  const shared = joined(resultType, type);
  if (shared) return Ok(shared);
  // Inside an inference window a pinned arm absorbs the placeholder; two
  // differing placeholders defer instead of failing.
  if (context.position.inferring && (hasInferred(resultType) || hasInferred(type))) {
    if (hasInferred(resultType) && hasInferred(type)) return deferInference();
    if (hasInferred(resultType)) return Ok(type);
    return Ok(resultType);
  }
  return failCoded(
    "match.armTypeMismatch",
    `Match arms have types ${typeName(resultType)} and ${typeName(type)}`,
    "every arm of a match must produce the same type",
    "make each arm end in a value of one type",
    arm.span,
  );
}

/**
 * Joins what the arms of a match may produce.
 * @param ranges - Each arm's range, in order.
 * @returns A range covering every arm, or undefined when any arm has none.
 */
function joinRanges(ranges: (Range | undefined)[]): Range | undefined {
  const [first, ...rest] = ranges;
  return rest.reduce((all, next) => all && next && union(all, next), first);
}

/**
 * Checks a match expression: the scrutinee, each arm's pattern, reachability,
 * and body, the shared result type, and exhaustiveness. A reference result is
 * copied into a shared temporary so borrow checking sees it live past the
 * match, exactly as an if-else does.
 * @param context - The checking context.
 * @param node - The match node.
 * @param core - The core checker callbacks.
 * @param expected - The width the surroundings expect, if any.
 * @returns The value or a diagnostic.
 */
export function checkMatch(
  context: CheckContext,
  node: MatchNode,
  core: LiteralCore,
  expected?: Type,
): Checked {
  const width = expected ?? valueDemand(context, node);
  const scrutinee = core.checkNode(context, node.scrutinee);
  if (!scrutinee.ok) return scrutinee;
  const scrutineeType = scrutinee.value.type;

  const result = newLocal(context);
  let resultType: Type | undefined;
  let escapes: boolean | undefined;
  const ranges: (Range | undefined)[] = [];
  const seen: Set<string> = new Set();
  for (const arm of node.arms) {
    const patternCheck = checkArmPattern(context, arm, scrutineeType);
    if (!patternCheck.ok) return patternCheck;
    const coverage = checkArmCoverage(arm, seen);
    if (!coverage.ok) return coverage;
    seen.add(patternKey(arm.pattern));
    // A match is a value construct, so every arm body is a value position
    // where a break is rejected: each arm must produce a value.
    const outerValuePosition = context.position.valuePosition;
    context.position.valuePosition = true;
    const body = core.checkExpecting(context, arm.body, width);
    context.position.valuePosition = outerValuePosition;
    if (!body.ok) return body;
    const { temp, type, origin } = body.value;
    ranges.push(body.value.range);
    if (temp !== undefined) {
      emit(context, {
        kind: "store",
        dest: { local: result, derefs: 0 },
        src: temp,
        span: arm.span,
      });
    }
    if (origin !== undefined) escapes = (escapes ?? false) || origin === "local";
    if (resultType === undefined) {
      resultType = type;
    } else {
      const unified = unifyArmType(context, resultType, type, arm);
      if (!unified.ok) return Err(unified.error);
      resultType = unified.value;
    }
  }

  if (!isExhaustive(node.arms, scrutineeType)) {
    return failCoded(
      "match.notExhaustive",
      "Match is not exhaustive",
      "no arm is guaranteed to match, so add a '_' wildcard arm",
      "add 'case _ => ...;' as the final arm",
      node.span,
    );
  }
  return resultType!.kind === "ref" || resultType!.kind === "slice"
    ? Ok({ type: resultType!, temp: result, origin: escapes === true ? "local" : "caller" })
    : Ok({ type: resultType!, range: joinRanges(ranges) });
}
