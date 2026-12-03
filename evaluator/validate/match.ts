import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { MatchCase, MatchExpr, Scalar } from "../ast/ast.ts";
import { commonType, fits, rangeOf } from "../ast/numeric.ts";
import { literalOutOfRange, noSharedType } from "./base/errors";
import { kindOf, type CheckExpr, type Scopes, type ValueType } from "./base/scope";

/**
 * Reports the type of a pattern's literal.
 * @param value The literal.
 * @returns "boolean" for a boolean, otherwise the number's type.
 */
function patternType(value: Scalar): ValueType {
  return typeof value === "boolean" ? "boolean" : value.type;
}

/**
 * Checks that a case's pattern has the scrutinee's kind, that a number pattern fits its own type, and that the two number
 * types share a common type. The wildcard _ fits any value.
 * @param matchCase The case.
 * @param scrutinee The type of the value being matched.
 * @returns Ok if the pattern fits, or Err describing the mismatch.
 */
function checkPattern(matchCase: MatchCase, scrutinee: ValueType): Result<null, TuffError> {
  const literal = matchCase.pattern;
  if (literal === "_") return { ok: true, value: null };
  const type = patternType(literal);

  if (kindOf(type) !== kindOf(scrutinee)) {
    return invalidSource(matchCase.position, {
      message: `A case pattern is a ${kindOf(type)}, but the value to match is a ${kindOf(scrutinee)}.`,
      context: `the pattern at position ${matchCase.position}`,
      why: "A case can match only a value of its own type, so the comparison could never succeed.",
      fix: `Write a ${kindOf(scrutinee)} pattern, or match a ${kindOf(type)} value.`,
    });
  }
  if (typeof literal === "boolean" || scrutinee === "boolean") return { ok: true, value: null };

  const range = rangeOf(literal.type);

  if (!fits(literal.type, literal.value)) {
    return literalOutOfRange(matchCase.position, literal.value, literal.type, range.min, range.max);
  }
  if (commonType(scrutinee, literal.type) === undefined) return noSharedType(scrutinee, literal.type, matchCase.position, "match");
  return { ok: true, value: null };
}

/**
 * Reports a match with no cases, which gives no value.
 * @param expr The empty match.
 * @returns A failed Result describing the error.
 */
function emptyMatch(expr: MatchExpr): Result<never, TuffError> {
  return invalidSource(expr.closing, {
    message: "A match needs at least one case.",
    context: "the match with no cases before its closing brace",
    why: "A match gives a value only through a case, so an empty match has none.",
    fix: "Add a case, such as case _ => 0;.",
  });
}

/**
 * Reports a match that some value has no case for.
 * @param expr The match.
 * @returns A failed Result describing the error.
 */
function uncovered(expr: MatchExpr): Result<never, TuffError> {
  return invalidSource(expr.closing, {
    message: "The match does not cover every value.",
    context: `the match whose closing brace is at position ${expr.closing}`,
    why: "A match needs a _ case, or cases for both true and false when it matches a boolean, so every value has a case.",
    fix: "Add a case with _ => ... to the match.",
  });
}

/**
 * Reports a case that no value can reach: one after _, or one repeating a literal an earlier case matched.
 * @param matchCase The unreachable case.
 * @returns A failed Result describing the error.
 */
function unreachable(matchCase: MatchCase): Result<never, TuffError> {
  return invalidSource(matchCase.position, {
    message: "This case can never match, because an earlier case already matches its value.",
    context: `the case at position ${matchCase.position}`,
    why: "A case after _ is unreachable, and so is a case that repeats a literal an earlier case already matched.",
    fix: "Remove this case, or change its pattern.",
  });
}

/**
 * Combines the type of the cases so far with the type of the next case's body. Every body must share a kind, and number
 * bodies widen to a common type.
 * @param type The combined type so far, or undefined before the first case.
 * @param next The next body's type.
 * @param position Zero-based source index of the case.
 * @returns Ok with the combined type, or Err describing the mismatch.
 */
function combineBodies(type: ValueType | undefined, next: ValueType, position: number): Result<ValueType, TuffError> {
  if (type === undefined) return { ok: true, value: next };

  if (kindOf(type) !== kindOf(next)) {
    return invalidSource(position, {
      message: `The cases of "match" have different types: a ${kindOf(type)} and a ${kindOf(next)}.`,
      context: `the case at position ${position}`,
      why: "The value of a match is the value of the case that runs, so every case must give the same type.",
      fix: `Make this case produce a ${kindOf(type)}, or make every case produce a ${kindOf(next)}.`,
    });
  }
  if (type === "boolean" || next === "boolean") return { ok: true, value: "boolean" };
  const shared = commonType(type, next);
  if (shared === undefined) return noSharedType(type, next, position, "match");
  return { ok: true, value: shared };
}

/**
 * Checks a match: the pattern and body of each case, then that every value has a case.
 * @param expr The match expression.
 * @param scopes The enclosing blocks.
 * @param check Checks the scrutinee and each case body.
 * @returns Ok with the type the case bodies share, or Err describing the first failure in source order.
 */
export function checkMatch(expr: MatchExpr, scopes: Scopes, check: CheckExpr): Result<ValueType, TuffError> {
  const scrutinee = check(expr.scrutinee, scopes);
  if (!scrutinee.ok) return scrutinee;

  if (expr.cases.length === 0) return emptyMatch(expr);

  const seen = new Set<string>();
  let seenWildcard = false;
  let type: ValueType | undefined;

  for (const matchCase of expr.cases) {
    const pattern = checkPattern(matchCase, scrutinee.value);
    if (!pattern.ok) return pattern;

    const body = check(matchCase.body, scopes);
    if (!body.ok) return body;

    const key = matchCase.pattern === "_" ? "_" : `${typeof matchCase.pattern === "boolean" ? matchCase.pattern : matchCase.pattern.value}`;
    if (seenWildcard || (matchCase.pattern !== "_" && seen.has(key))) return unreachable(matchCase);

    const combined = combineBodies(type, body.value, matchCase.position);
    if (!combined.ok) return combined;
    type = combined.value;
    if (matchCase.pattern === "_") seenWildcard = true;
    else seen.add(key);
  }

  const covered = seenWildcard || (scrutinee.value === "boolean" && seen.has("true") && seen.has("false"));
  if (!covered || type === undefined) return uncovered(expr);
  return { ok: true, value: type };
}
