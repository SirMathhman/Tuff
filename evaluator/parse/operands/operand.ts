import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { AmpersandToken, LetToken, NotToken, OpToken, Token } from "../../../lexer/tokens";
import type { Expr } from "../../ast/ast";
import { numOf } from "../../ast/numeric";
import { type Cursor, describeFound, isCloser, MAX_NESTING, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";
import { dereference } from "../base/reference";
import { accessChain, callChain, localChain, modulePathChain } from "../collection/access";
import { arrayOperand } from "../collection/array";
import { } from "../collection/call";
import { variantOperand } from "../collection/enum";
import { structLiteral } from "../collection/struct";
import { startsParenFunction, startsModulePath, startsVariant, startsCall, startsStructLiteral } from "../lookahead/starts";
import { matchOperand } from "../match/match";
import { block } from "./block";
import { ifOperand } from "./conditional";
import { parenFunctionOperand } from "./function";

/**
 * Returns the closing character that a grouping opener requires.
 * @param token The token to check, if any.
 * @returns ")" for "(", "}" for "{", or undefined if the token opens no group.
 */
export function closerFor(token: Token | undefined): ")" | "}" | undefined {
  if (token?.kind === "paren" && token.paren === "(") return ")";
  if (token?.kind === "brace" && token.brace === "{") return "}";
  return undefined;
}

/**
 * Parses the body of a group: a block for braces, an expression for parentheses.
 * @param cursor The read position, just past the opening bracket.
 * @param closer The closing character the group requires.
 * @param parseExpression Parses the expression inside a group.
 * @returns Ok with the group's expression, or Err describing the failure.
 */
export function groupBody(cursor: Cursor, closer: ")" | "}", parseExpression: ParseExpression): Result<Expr, TuffError> {
  if (closer === "}") {
    const parsed = block(cursor, parseExpression);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { kind: "block", body: parsed.value } };
  }
  return parseExpression(cursor);
}

/**
 * Parses a group that starts at an opening bracket, and checks that it closes with the matching bracket.
 * @param cursor The read position, at the opening bracket.
 * @param token The opening bracket token.
 * @param closer The closing character the group requires.
 * @param parseExpression Parses the expression inside a group.
 * @returns Ok with the group's expression, or Err describing the failure.
 */
export function groupOperand(cursor: Cursor, token: Token, closer: ")" | "}", parseExpression: ParseExpression): Result<Expr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(token.position);
  cursor.index++;
  cursor.depth++;
  const inner = groupBody(cursor, closer, parseExpression);
  cursor.depth--;
  if (!inner.ok) return inner;
  const close = cursor.tokens[cursor.index];

  if (!isCloser(close, closer)) {
    return invalidSource(close?.position ?? cursor.sourceLength, {
      message: `Expected '${closer}' to close the group opened at position ${token.position}, but found a different token.`,
      context: `the group opened at position ${token.position}`,
      why: `A group must end with its matching bracket, so '${closer}' is required before the next token.`,
      fix: `Add '${closer}' where the group should end, or remove the unmatched opener.`,
    });
  }
  cursor.index++;
  return inner;
}

/**
 * Reports a let keyword that appears where a value is expected.
 * @param token The let keyword token.
 * @returns A failed Result explaining where let is allowed.
 */
export function misplacedLet(token: LetToken): Result<Expr, TuffError> {
  return invalidSource(token.position, {
    message: '"let" starts a declaration, but a value is expected here.',
    context: `the "let" at position ${token.position}`,
    why: "A declaration is a statement, and statements may appear only at the start of a block or the program.",
    fix: "Move the declaration to the start of a block or the program, such as { let x = 1; x }.",
  });
}

/**
 * Reports the fn keyword where a function is written as a value, which has no keyword of its own.
 * @param token The fn keyword token.
 * @returns A failed Result explaining how to write a function value.
 */
export function misplacedFn(token: Token): Result<Expr, TuffError> {
  return invalidSource(token.position, {
    message: "The fn keyword starts a function declaration, but a function value is written without it.",
    context: `the "fn" at position ${token.position}`,
    why: "A function written as a value starts with its parameters in parentheses, and the fn keyword is used only for a declaration that starts a statement.",
    fix: "Remove fn and write the parameters in parentheses, such as (first : I32, second : I32) : I32 => first + second.",
  });
}

/**
 * Reports an ampersand that appears where a value is expected.
 * @param token The ampersand token.
 * @returns A failed Result explaining where references may appear.
 */
export function misplacedAmpersand(token: AmpersandToken): Result<Expr, TuffError> {
  return invalidSource(token.position, {
    message: 'The "&" starts a reference, which can only be declared with let, but a value is expected here.',
    context: `the "&" at position ${token.position}`,
    why: "A reference is created only in a let declaration, where it names a binding to point at.",
    fix: "Declare the reference with let r = &x; and read it with *r.",
  });
}

/**
 * Parses `!` and the operand that follows it.
 * @param cursor The read position, at the exclamation mark.
 * @param token The exclamation mark token.
 * @param parseExpression Parses the expression inside a group.
 * @returns Ok with the negation, or Err describing the failure.
 */
export function negation(cursor: Cursor, token: NotToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  cursor.index++;
  const inner = operand(cursor, parseExpression);
  if (!inner.ok) return inner;
  return { ok: true, value: { kind: "not", operand: inner.value, position: token.position } };
}

/**
 * Parses `-` and the operand that follows it, as a negation of a number.
 * @param cursor The read position, at the minus sign.
 * @param token The minus sign token.
 * @param parseExpression Parses the expression inside a group.
 * @returns Ok with the negation, or Err describing the failure.
 */
export function negate(cursor: Cursor, token: OpToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  cursor.index++;
  const inner = operand(cursor, parseExpression);
  if (!inner.ok) return inner;
  return { ok: true, value: { kind: "negate", operand: inner.value, position: token.position } };
}

/**
 * Parses one operand: a literal, a name, a dereference, a negation, a group, a conditional or a match.
 * @param cursor The read position.
 * @param parseExpression Parses the expression inside a group or conditional.
 * @returns Ok with the operand, or Err describing the failure.
 */
export function operand(cursor: Cursor, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const token = cursor.tokens[cursor.index];
  const closer = closerFor(token);

  if (startsParenFunction(cursor.tokens, cursor.index)) return parenFunctionOperand(cursor, parseExpression);
  if (token && closer) return groupOperand(cursor, token, closer, parseExpression);
  if (token?.kind === "not") return negation(cursor, token, parseExpression);
  if (token?.kind === "op" && token.op === "-") return negate(cursor, token, parseExpression);
  if (token?.kind === "op" && token.op === "*") return dereference(cursor);

  if (token?.kind === "this") return localChain(cursor, token, parseExpression);

  if (token?.kind === "identifier") {
    if (startsModulePath(cursor.tokens, cursor.index)) return modulePathChain(cursor, token, parseExpression);
    if (startsVariant(cursor.tokens, cursor.index)) return variantOperand(cursor, token);
    if (startsCall(cursor.tokens, cursor.index)) return callChain(cursor, token, parseExpression, "visible");
    return startsStructLiteral(cursor.tokens, cursor.index) ? structLiteral(cursor, token, parseExpression) : accessChain(cursor, token, parseExpression);
  }
  if (token?.kind === "bracket" && token.bracket === "[") return arrayOperand(cursor, token, parseExpression);
  if (token?.kind === "if") return ifOperand(cursor, token, parseExpression);
  if (token?.kind === "match") return matchOperand(cursor, token, parseExpression);
  if (token?.kind === "fn") return misplacedFn(token);
  if (token?.kind === "let") return misplacedLet(token);
  if (token?.kind === "ampersand") return misplacedAmpersand(token);

  if (token?.kind === "bool") {
    cursor.index++;
    return { ok: true, value: { kind: "literal", value: token.value, position: token.position } };
  }

  if (token?.kind !== "number") {
    return invalidSource(token?.position ?? cursor.sourceLength, {
      message: "Expected a number, true or false, or a group here.",
      context: `${describeFound(token)} where a value should start`,
      why: "An operator, a closing bracket or the end of the source cannot begin a value.",
      fix: "Insert a number, true or false, or a parenthesized or braced expression, at this position.",
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "literal", value: numOf(token), position: token.position } };
}
