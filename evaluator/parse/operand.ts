import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { AmpersandToken, IdentifierToken, LetToken, NotToken, Token } from "../../lexer/tokenize.ts";
import { block } from "./block.ts";
import { type Cursor, describeFound, isCloser, lookupStatic, MAX_NESTING, type ParseExpression, type Typed } from "./cursor.ts";
import { ifOperand } from "./conditional.ts";
import { matchOperand } from "./match/match.ts";
import { nestingError, typeMismatch } from "./errors.ts";
import { dereference } from "./reference.ts";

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
 * @returns Ok with the group's typed value, or Err describing the failure.
 */
export function groupBody(cursor: Cursor, closer: ")" | "}", parseExpression: ParseExpression): Result<Typed, TuffError> {
  if (closer === "}") {
    const parsed = block(cursor, parseExpression);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { expr: { kind: "block", body: parsed.value.body }, type: parsed.value.type } };
  }
  return parseExpression(cursor);
}

/**
 * Parses a group that starts at an opening bracket, and checks that it closes with the matching bracket.
 * @param cursor The read position, at the opening bracket.
 * @param token The opening bracket token.
 * @param closer The closing character the group requires.
 * @param parseExpression Parses the expression inside a group.
 * @returns Ok with the group's typed value, or Err describing the failure.
 */
export function groupOperand(
  cursor: Cursor,
  token: Token,
  closer: ")" | "}",
  parseExpression: ParseExpression,
): Result<Typed, TuffError> {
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
 * Resolves a name to the scalar bound by an enclosing let declaration.
 * @param cursor The read position, at the name.
 * @param token The identifier token being read.
 * @returns Ok with the typed name, or Err if no enclosing block declares it or it holds a reference.
 */
export function nameOperand(cursor: Cursor, token: IdentifierToken): Result<Typed, TuffError> {
  const binding = lookupStatic(cursor.scopes, token.name);

  if (binding === undefined) {
    return invalidSource(token.position, {
      message: `Name "${token.name}" is not declared.`,
      context: `the name "${token.name}" at position ${token.position}`,
      why: "A name can be used only after a let declaration binds it in this block or an enclosing one.",
      fix: `Declare it with "let ${token.name} = ...;" in this block or an enclosing one before using it.`,
    });
  }

  if (binding.kind === "reference") {
    return invalidSource(token.position, {
      message: `Name "${token.name}" holds a reference, and a reference cannot be used as a value.`,
      context: `the name "${token.name}" at position ${token.position}`,
      why: "A reference is an alias, not a value, so it cannot be combined with other values.",
      fix: `Read the value it points to with *${token.name}.`,
    });
  }
  cursor.index++;
  return { ok: true, value: { expr: { kind: "name", name: token.name, position: token.position }, type: binding.type } };
}

/**
 * Reports a let keyword that appears where a value is expected.
 * @param token The let keyword token.
 * @returns A failed Result explaining where let is allowed.
 */
export function misplacedLet(token: LetToken): Result<Typed, TuffError> {
  return invalidSource(token.position, {
    message: '"let" starts a declaration, but a value is expected here.',
    context: `the "let" at position ${token.position}`,
    why: "A declaration is a statement, and statements may appear only at the start of a block or the program.",
    fix: "Move the declaration to the start of a block or the program, such as { let x = 1; x }.",
  });
}

/**
 * Reports an ampersand that appears where a value is expected.
 * @param token The ampersand token.
 * @returns A failed Result explaining where references may appear.
 */
export function misplacedAmpersand(token: AmpersandToken): Result<Typed, TuffError> {
  return invalidSource(token.position, {
    message: 'The "&" starts a reference, which can only be declared with let, but a value is expected here.',
    context: `the "&" at position ${token.position}`,
    why: "A reference is created only in a let declaration, where it names a binding to point at.",
    fix: "Declare the reference with let r = &x; and read it with *r.",
  });
}

/**
 * Applies `!` to the operand that follows it.
 * @param cursor The read position, at the exclamation mark.
 * @param token The exclamation mark token.
 * @param parseExpression Parses the expression inside a group.
 * @returns Ok with the negation, or Err if the operand is a number.
 */
export function negation(cursor: Cursor, token: NotToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  cursor.index++;
  const inner = operand(cursor, parseExpression);
  if (!inner.ok) return inner;
  if (inner.value.type !== "boolean") return typeMismatch(inner.value.type, "boolean", token.position, "!");
  return {
    ok: true,
    value: { expr: { kind: "not", operand: inner.value.expr, position: token.position }, type: "boolean" },
  };
}

/**
 * Parses one operand: a literal, a declared name, a dereference, a negation, a group or a conditional.
 * @param cursor The read position.
 * @param parseExpression Parses the expression inside a group or conditional.
 * @returns Ok with the typed operand, or Err describing the failure.
 */
export function operand(cursor: Cursor, parseExpression: ParseExpression): Result<Typed, TuffError> {
  const token = cursor.tokens[cursor.index];
  const closer = closerFor(token);

  if (token && closer) return groupOperand(cursor, token, closer, parseExpression);
  if (token?.kind === "not") return negation(cursor, token, parseExpression);
  if (token?.kind === "op" && token.op === "*") return dereference(cursor);
  if (token?.kind === "identifier") return nameOperand(cursor, token);
  if (token?.kind === "if") return ifOperand(cursor, token, parseExpression);
  if (token?.kind === "match") return matchOperand(cursor, token, parseExpression);
  if (token?.kind === "let") return misplacedLet(token);
  if (token?.kind === "ampersand") return misplacedAmpersand(token);

  if (token?.kind === "bool") {
    cursor.index++;
    return { ok: true, value: { expr: { kind: "literal", value: token.value }, type: "boolean" } };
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
  return { ok: true, value: { expr: { kind: "literal", value: token.value }, type: "number" } };
}
