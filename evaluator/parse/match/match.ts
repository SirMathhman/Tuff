import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { MatchToken } from "../../../lexer/tokenize.ts";
import type { MatchCase, Scalar } from "../../ast/ast.ts";
import { type Cursor, describeFound, MAX_NESTING, type ParseExpression, type Typed, type ValueType } from "../cursor.ts";
import { nestingError } from "../errors.ts";

/** The cases of a match and the type every case body produces. */
interface CaseList {
  /** The cases, in source order. */
  cases: MatchCase[];
  /** The type shared by every case body. */
  type: ValueType;
}

/**
 * Parses the parenthesized value of a match, which is the value every case is compared with.
 * @param cursor The read position, just past the match keyword.
 * @param parseExpression Parses the value.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function scrutinee(cursor: Cursor, parseExpression: ParseExpression): Result<Typed, TuffError> {
  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "paren" || open.paren !== "(") {
    return invalidSource(open?.position ?? cursor.sourceLength, {
      message: 'Expected "(" after "match".',
      context: `${describeFound(open)} where the value to match should open`,
      why: "The value to match is written in parentheses, so it is separated from the cases.",
      fix: "Write the value in parentheses, such as match (x) { case _ => 0; }.",
    });
  }
  cursor.index++;
  const value = parseExpression(cursor);
  if (!value.ok) return value;

  const close = cursor.tokens[cursor.index];

  if (close?.kind !== "paren" || close.paren !== ")") {
    return invalidSource(close?.position ?? cursor.sourceLength, {
      message: 'Expected ")" to close the value of "match".',
      context: `${describeFound(close)} where the value should end`,
      why: "The parentheses around the value must be closed before the cases begin.",
      fix: "Add \")\" after the value, such as match (x) { case _ => 0; }.",
    });
  }
  cursor.index++;
  return value;
}

/**
 * Parses the pattern of one case: a boolean or number literal, or _ for any value.
 * @param cursor The read position, at the pattern.
 * @param scrutineeType The type of the value being matched.
 * @returns Ok with the pattern, or Err if it is not a literal, or is a literal of another type.
 */
function pattern(cursor: Cursor, scrutineeType: ValueType): Result<Scalar | "_", TuffError> {
  const token = cursor.tokens[cursor.index];

  if (token?.kind === "identifier" && token.name === "_") {
    cursor.index++;
    return { ok: true, value: "_" };
  }

  if (token?.kind !== "number" && token?.kind !== "bool") {
    return invalidSource(token?.position ?? cursor.sourceLength, {
      message: "Expected a pattern: a number, true, false or _.",
      context: `${describeFound(token)} where a pattern should be`,
      why: "A case compares the value with a literal, or matches any value with _.",
      fix: 'Write true, false, a number, or _ after "case".',
    });
  }
  const value: Scalar = token.value;
  const type: ValueType = typeof value === "boolean" ? "boolean" : "number";

  if (type !== scrutineeType) {
    return invalidSource(token.position, {
      message: `A case pattern is a ${type}, but the value to match is a ${scrutineeType}.`,
      context: `the pattern at position ${token.position}`,
      why: "A case can match only a value of its own type, so the comparison could never succeed.",
      fix: `Write a ${scrutineeType} pattern, or match a ${type} value.`,
    });
  }
  cursor.index++;
  return { ok: true, value };
}

/** One parsed case: its pattern, its body, and where its pattern starts. */
interface CaseParts {
  /** The literal to compare with, or "_". */
  pattern: Scalar | "_";
  /** The typed body the case gives. */
  body: Typed;
  /** Zero-based source index of the pattern. */
  position: number;
}

/**
 * Parses one case after its keyword: a pattern, "=>", a body, and the semicolon that ends it.
 * @param cursor The read position, just past the case keyword.
 * @param scrutineeType The type of the value being matched.
 * @param parseExpression Parses the case body.
 * @returns Ok with the case, or Err describing the failure.
 */
function oneCase(cursor: Cursor, scrutineeType: ValueType, parseExpression: ParseExpression): Result<CaseParts, TuffError> {
  const position = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  const found = pattern(cursor, scrutineeType);
  if (!found.ok) return found;

  const arrow = cursor.tokens[cursor.index];

  if (arrow?.kind !== "arrow") {
    return invalidSource(arrow?.position ?? cursor.sourceLength, {
      message: 'Expected "=>" after the pattern of a case.',
      context: `${describeFound(arrow)} where "=>" should follow the pattern`,
      why: "The arrow separates a case's pattern from the value it gives.",
      fix: 'Write "=>" and a value after the pattern, such as case _ => 0;.',
    });
  }
  cursor.index++;

  const body = parseExpression(cursor);
  if (!body.ok) return body;

  const semicolon = cursor.tokens[cursor.index];

  if (semicolon?.kind !== "semicolon") {
    return invalidSource(semicolon?.position ?? cursor.sourceLength, {
      message: 'Expected ";" after the value of a case.',
      context: `${describeFound(semicolon)} where the case should end`,
      why: "Each case ends with a semicolon, so the next case can begin.",
      fix: 'End the case with ";", such as case _ => 0;.',
    });
  }
  cursor.index++;
  return { ok: true, value: { pattern: found.value, body: body.value, position } };
}

/**
 * Checks the end of the cases: the closing brace, at least one case, and that every value has a case.
 * @param cursor The read position, at the token after the last case.
 * @param cases The cases parsed.
 * @param type The type every case body produces, or undefined if there are no cases.
 * @param covered Whether a _ case or both boolean cases are present.
 * @returns Ok with the cases and their type, or Err describing the failure.
 */
function finishCases(cursor: Cursor, cases: MatchCase[], type: ValueType | undefined, covered: boolean): Result<CaseList, TuffError> {
  const close = cursor.tokens[cursor.index];

  if (close?.kind !== "brace" || close.brace !== "}") {
    return invalidSource(close?.position ?? cursor.sourceLength, {
      message: 'Expected "case" or "}" in the match.',
      context: `${describeFound(close)} where a case or the closing brace should be`,
      why: "The cases of a match run until its closing brace, and each case starts with the case keyword.",
      fix: 'Write another "case", or close the match with "}".',
    });
  }

  if (type === undefined) {
    return invalidSource(close.position, {
      message: "A match needs at least one case.",
      context: "the match with no cases before its closing brace",
      why: "A match gives a value only through a case, so an empty match has none.",
      fix: "Add a case, such as case _ => 0;.",
    });
  }

  if (!covered) {
    return invalidSource(close.position, {
      message: "The match does not cover every value.",
      context: `the match whose closing brace is at position ${close.position}`,
      why: "A match needs a _ case, or cases for both true and false when it matches a boolean, so every value has a case.",
      fix: "Add a case with _ => ... to the match.",
    });
  }
  return { ok: true, value: { cases, type } };
}

/**
 * Parses the cases of a match, each `case pattern => body;`, up to the closing brace.
 * @param cursor The read position, just past the opening brace.
 * @param scrutineeType The type of the value being matched.
 * @param parseExpression Parses each case body.
 * @returns Ok with the cases and their shared type, or Err describing the failure.
 */
function caseList(cursor: Cursor, scrutineeType: ValueType, parseExpression: ParseExpression): Result<CaseList, TuffError> {
  const cases: MatchCase[] = [];
  const seen = new Set<Scalar>();
  let seenWildcard = false;
  let type: ValueType | undefined;

  while (cursor.tokens[cursor.index]?.kind === "case") {
    cursor.index++;
    const parsed = oneCase(cursor, scrutineeType, parseExpression);
    if (!parsed.ok) return parsed;
    const { pattern: found, body, position } = parsed.value;

    if (seenWildcard || (found !== "_" && seen.has(found))) {
      return invalidSource(position, {
        message: "This case can never match, because an earlier case already matches its value.",
        context: `the case at position ${position}`,
        why: "A case after _ is unreachable, and so is a case that repeats a literal an earlier case already matched.",
        fix: "Remove this case, or change its pattern.",
      });
    }

    if (type !== undefined && type !== body.type) {
      return invalidSource(position, {
        message: `The cases of "match" have different types: a ${type} and a ${body.type}.`,
        context: `the case at position ${position}`,
        why: "The value of a match is the value of the case that runs, so every case must give the same type.",
        fix: `Make this case produce a ${type}, or make every case produce a ${body.type}.`,
      });
    }
    type = body.type;
    if (found === "_") seenWildcard = true;
    else seen.add(found);
    cases.push({ pattern: found, body: body.expr, position });
  }

  const covered = seenWildcard || (scrutineeType === "boolean" && seen.has(true) && seen.has(false));
  return finishCases(cursor, cases, type, covered);
}

/**
 * Parses a match expression: a parenthesized value, then cases in braces.
 * @param cursor The read position, at the match keyword.
 * @param token The match keyword token.
 * @param parseExpression Parses the value and each case body.
 * @returns Ok with the typed match, or Err describing the failure.
 */
function matchExpression(cursor: Cursor, token: MatchToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  cursor.index++;
  const value = scrutinee(cursor, parseExpression);
  if (!value.ok) return value;

  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "brace" || open.brace !== "{") {
    return invalidSource(open?.position ?? cursor.sourceLength, {
      message: 'Expected "{" to open the cases of "match".',
      context: `${describeFound(open)} where the cases should open`,
      why: "The cases of a match are written in braces after the value.",
      fix: "Write the cases in braces, such as match (x) { case _ => 0; }.",
    });
  }
  cursor.index++;

  const cases = caseList(cursor, value.value.type, parseExpression);
  if (!cases.ok) return cases;
  cursor.index++;

  return {
    ok: true,
    value: {
      expr: { kind: "match", scrutinee: value.value.expr, cases: cases.value.cases, position: token.position },
      type: cases.value.type,
    },
  };
}

/**
 * Parses a match in operand position, counting it toward the nesting limit.
 * @param cursor The read position, at the match keyword.
 * @param token The match keyword token.
 * @param parseExpression Parses the value and each case body.
 * @returns Ok with the typed match, or Err describing the failure.
 */
export function matchOperand(cursor: Cursor, token: MatchToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.depth++;
  const result = matchExpression(cursor, token, parseExpression);
  cursor.depth--;
  return result;
}
