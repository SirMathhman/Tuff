import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { MatchCase, MatchExpr, Scalar } from "../ast/ast.ts";
import { type CheckExpr, type Scopes, type ValueType } from "./scope.ts";

/**
 * Reports the type of a scalar.
 * @param value The scalar.
 * @returns "boolean" for a boolean, otherwise "number".
 */
function typeOfScalar(value: Scalar): ValueType {
  return typeof value === "boolean" ? "boolean" : "number";
}

/**
 * Checks that a case's pattern has the scrutinee's type. The wildcard _ has every type.
 * @param matchCase The case.
 * @param scrutinee The type of the value being matched.
 * @returns Ok if the pattern fits, or Err describing the mismatch.
 */
function checkPattern(matchCase: MatchCase, scrutinee: ValueType): Result<null, TuffError> {
  if (matchCase.pattern === "_") return { ok: true, value: null };
  const type = typeOfScalar(matchCase.pattern);
  if (type === scrutinee) return { ok: true, value: null };

  return invalidSource(matchCase.position, {
    message: `A case pattern is a ${type}, but the value to match is a ${scrutinee}.`,
    context: `the pattern at position ${matchCase.position}`,
    why: "A case can match only a value of its own type, so the comparison could never succeed.",
    fix: `Write a ${scrutinee} pattern, or match a ${type} value.`,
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
 * Checks a match: the pattern and body of each case, then that every value has a case.
 * @param expr The match expression.
 * @param scopes The enclosing blocks.
 * @param check Checks the scrutinee and each case body.
 * @returns Ok with the type every case body produces, or Err describing the first failure in source order.
 */
export function checkMatch(expr: MatchExpr, scopes: Scopes, check: CheckExpr): Result<ValueType, TuffError> {
  const scrutinee = check(expr.scrutinee, scopes);
  if (!scrutinee.ok) return scrutinee;

  if (expr.cases.length === 0) return emptyMatch(expr);

  const seen = new Set<Scalar>();
  let seenWildcard = false;
  let type: ValueType | undefined;

  for (const matchCase of expr.cases) {
    const pattern = checkPattern(matchCase, scrutinee.value);
    if (!pattern.ok) return pattern;

    const body = check(matchCase.body, scopes);
    if (!body.ok) return body;

    if (seenWildcard || (matchCase.pattern !== "_" && seen.has(matchCase.pattern))) return unreachable(matchCase);

    if (type !== undefined && type !== body.value) {
      return invalidSource(matchCase.position, {
        message: `The cases of "match" have different types: a ${type} and a ${body.value}.`,
        context: `the case at position ${matchCase.position}`,
        why: "The value of a match is the value of the case that runs, so every case must give the same type.",
        fix: `Make this case produce a ${type}, or make every case produce a ${body.value}.`,
      });
    }
    type = body.value;
    if (matchCase.pattern === "_") seenWildcard = true;
    else seen.add(matchCase.pattern);
  }

  const covered = seenWildcard || (scrutinee.value === "boolean" && seen.has(true) && seen.has(false));

  if (!covered || type === undefined) return uncovered(expr);
  return { ok: true, value: type };
}
