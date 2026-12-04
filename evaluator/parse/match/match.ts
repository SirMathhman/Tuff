import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { MatchToken } from "../../../lexer/tokens.ts";
import type { Expr, MatchCase, Operand } from "../../ast/ast.ts";
import { numOf } from "../../ast/numeric.ts";
import { type Cursor, describeFound, MAX_NESTING, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";
import { variantNamed } from "../collection/enum";
import { startsVariant } from "../lookahead/starts.ts";

/** The cases of a match and the position of the brace that closes them. */
interface CaseList {
  /** The cases, in source order. */
  cases: MatchCase[];
  /** Zero-based source index of the closing brace. */
  closing: number;
}

/**
 * Parses the parenthesized value of a match, which is the value every case is compared with.
 * @param cursor The read position, just past the match keyword.
 * @param parseExpression Parses the value.
 * @returns Ok with the value, or Err describing the failure.
 */
function scrutinee(cursor: Cursor, parseExpression: ParseExpression): Result<Expr, TuffError> {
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
      fix: 'Add ")" after the value, such as match (x) { case _ => 0; }.',
    });
  }
  cursor.index++;
  return value;
}

/**
 * Parses the pattern of one case: a boolean or number literal, or _ for any value.
 * @param cursor The read position, at the pattern.
 * @returns Ok with the pattern, or Err if the token is not a literal or _.
 */
function pattern(cursor: Cursor): Result<Operand | "_", TuffError> {
  const token = cursor.tokens[cursor.index];

  if (token?.kind === "identifier" && token.name === "_") {
    cursor.index++;
    return { ok: true, value: "_" };
  }

  if (token?.kind === "identifier" && startsVariant(cursor.tokens, cursor.index)) return variantNamed(cursor, token);

  if (token?.kind !== "number" && token?.kind !== "bool") {
    return invalidSource(token?.position ?? cursor.sourceLength, {
      message: "Expected a pattern: a number, true, false, a variant such as Color::Red, or _.",
      context: `${describeFound(token)} where a pattern should be`,
      why: "A case compares the value with a literal or a variant, or matches any value with _.",
      fix: 'Write true, false, a number, a variant such as Color::Red, or _ after "case".',
    });
  }
  cursor.index++;
  if (token.kind === "bool") return { ok: true, value: token.value };
  return { ok: true, value: numOf(token) };
}

/**
 * Parses one case after its keyword: a pattern, "=>", a body, and the semicolon that ends it.
 * @param cursor The read position, just past the case keyword.
 * @param parseExpression Parses the case body.
 * @returns Ok with the case, or Err describing the failure.
 */
function oneCase(cursor: Cursor, parseExpression: ParseExpression): Result<MatchCase, TuffError> {
  const position = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  const found = pattern(cursor);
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
 * Parses the cases of a match, each `case pattern => body;`, up to the closing brace.
 * @param cursor The read position, just past the opening brace.
 * @param parseExpression Parses each case body.
 * @returns Ok with the cases and the closing brace, or Err describing the failure.
 */
function caseList(cursor: Cursor, parseExpression: ParseExpression): Result<CaseList, TuffError> {
  const cases: MatchCase[] = [];

  while (cursor.tokens[cursor.index]?.kind === "case") {
    cursor.index++;
    const parsed = oneCase(cursor, parseExpression);
    if (!parsed.ok) return parsed;
    cases.push(parsed.value);
  }

  const close = cursor.tokens[cursor.index];

  if (close?.kind !== "brace" || close.brace !== "}") {
    return invalidSource(close?.position ?? cursor.sourceLength, {
      message: 'Expected "case" or "}" in the match.',
      context: `${describeFound(close)} where a case or the closing brace should be`,
      why: "The cases of a match run until its closing brace, and each case starts with the case keyword.",
      fix: 'Write another "case", or close the match with "}".',
    });
  }
  return { ok: true, value: { cases, closing: close.position } };
}

/**
 * Parses a match expression: a parenthesized value, then cases in braces.
 * @param cursor The read position, at the match keyword.
 * @param token The match keyword token.
 * @param parseExpression Parses the value and each case body.
 * @returns Ok with the match expression, or Err describing the failure.
 */
function matchExpression(cursor: Cursor, token: MatchToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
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

  const cases = caseList(cursor, parseExpression);
  if (!cases.ok) return cases;
  cursor.index++;

  return {
    ok: true,
    value: { kind: "match", scrutinee: value.value, cases: cases.value.cases, position: token.position, closing: cases.value.closing },
  };
}

/**
 * Parses a match in operand position, counting it toward the nesting limit.
 * @param cursor The read position, at the match keyword.
 * @param token The match keyword token.
 * @param parseExpression Parses the value and each case body.
 * @returns Ok with the match expression, or Err describing the failure.
 */
export function matchOperand(cursor: Cursor, token: MatchToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.depth++;
  const result = matchExpression(cursor, token, parseExpression);
  cursor.depth--;
  return result;
}
