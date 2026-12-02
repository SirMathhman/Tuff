import { type Result } from "../core/result.ts";
import { fail, invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";
import type { IdentifierToken, LetToken, Token } from "../lexer/tokenize.ts";
import { block, program } from "./block.ts";
import { type Cursor, isCloser, lookup } from "./cursor.ts";

/** Deepest allowed parenthesis nesting. Deeper input returns an error instead of exhausting the stack. */
const MAX_NESTING = 1000;

/** Parses the body of a group. Passed in so operand does not import the group parsers. */
type ParseGroup = (cursor: Cursor, closer: ")" | "}") => Result<number, TuffError>;

/**
 * Returns the closing character that a grouping opener requires.
 * @param token The token to check, if any.
 * @returns ")" for "(", "}" for "{", or undefined if the token opens no group.
 */
function closerFor(token: Token | undefined): ")" | "}" | undefined {
  if (token?.kind === "paren" && token.paren === "(") return ")";
  if (token?.kind === "brace" && token.brace === "{") return "}";
  return undefined;
}

/**
 * Parses the body of a group: a block for braces, an expression for parentheses.
 * @param cursor The read position, just past the opening bracket.
 * @param closer The closing character the group requires.
 * @returns Ok with the group's value, or Err describing the failure.
 */
function groupBody(cursor: Cursor, closer: ")" | "}"): Result<number, TuffError> {
  return closer === "}" ? block(cursor, expression) : expression(cursor);
}

/**
 * Resolves a name to the value bound by an enclosing let declaration.
 * @param cursor The read position, at the name.
 * @param token The identifier token being read.
 * @returns Ok with the bound value, or Err if no enclosing block declares the name.
 */
function identifierOperand(cursor: Cursor, token: IdentifierToken): Result<number, TuffError> {
  const binding = lookup(cursor.scopes, token.name);

  if (binding === undefined) {
    return invalidSource(
      token.position,
      `Name "${token.name}" is not declared.`,
      `Declare it with "let ${token.name} = ...;" in this block or an enclosing one before using it.`,
    );
  }

  if (typeof binding.value !== "number") {
    return invalidSource(
      token.position,
      `Name "${token.name}" holds a reference, and a reference cannot be used as a number.`,
      `Read the value it points to with *${token.name}.`,
    );
  }
  cursor.index++;
  return { ok: true, value: binding.value };
}

/**
 * Reads the number that a reference points at, for `*name`.
 * @param cursor The read position, at the `*`.
 * @returns Ok with the referenced number, or Err if the name is not a reference to a number.
 */
function dereference(cursor: Cursor): Result<number, TuffError> {
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      `Expected a reference name after "*", but found ${nameToken === undefined ? "the end of the source" : "something else"}.`,
      'Write "*" followed by a name bound to a reference, such as *y.',
    );
  }
  const binding = lookup(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is not declared.`,
      `Declare it with "let ${nameToken.name} = &x;" before dereferencing it.`,
    );
  }
  const held = binding.value;

  if (typeof held === "number") {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" holds a number, not a reference, so "*" has nothing to read.`,
      `Remove the "*", or bind "${nameToken.name}" to a reference with let ${nameToken.name} = &x;.`,
    );
  }
  const target = held.target.value;

  if (typeof target !== "number") {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" refers to a reference, and only a number can be read here.`,
      "Point the reference at a binding that holds a number.",
    );
  }
  cursor.index++;
  return { ok: true, value: target };
}

/**
 * Reports a let keyword that appears where a value is expected.
 * @param token The let keyword token.
 * @returns A failed Result explaining where let is allowed.
 */
function misplacedLet(token: LetToken): Result<number, TuffError> {
  return invalidSource(
    token.position,
    '"let" starts a declaration, so it can only come at the start of a block or the program, not where a value is expected.',
    "Move the declaration to the start of a block or the program, such as { let x = 1; x }.",
  );
}

/**
 * Parses one operand: a number, a declared name, or a group.
 * @param cursor The read position.
 * @param parseGroup Parses the body of a group.
 * @returns Ok with the operand's value, or Err describing the failure.
 */
function operand(cursor: Cursor, parseGroup: ParseGroup): Result<number, TuffError> {
  const token = cursor.tokens[cursor.index];
  const closer = closerFor(token);

  if (token && closer) {
    if (cursor.depth >= MAX_NESTING) {
      return invalidSource(
        token.position,
        "Groups are nested more than 1,000 levels deep, so the parser stops here to avoid exhausting the stack.",
        "Reduce the nesting to 1,000 levels or fewer.",
      );
    }
    cursor.index++;
    cursor.depth++;
    const inner = parseGroup(cursor, closer);
    cursor.depth--;
    if (!inner.ok) return inner;
    const close = cursor.tokens[cursor.index];

    if (!isCloser(close, closer)) {
      return invalidSource(
        close?.position ?? cursor.sourceLength,
        `Expected '${closer}' to close the group opened at position ${token.position}, but found a different token.`,
        `Add '${closer}' where the group should end, or remove the unmatched opener.`,
      );
    }
    cursor.index++;
    return inner;
  }

  if (token?.kind === "op" && token.op === "*") return dereference(cursor);
  if (token?.kind === "identifier") return identifierOperand(cursor, token);
  if (token?.kind === "let") return misplacedLet(token);

  if (token?.kind !== "number") {
    return invalidSource(
      token?.position ?? cursor.sourceLength,
      "Expected a number or a group here, but found an operator, a closing bracket, or the end of the source.",
      "Insert a number, or a parenthesized or braced expression, at this position.",
    );
  }
  cursor.index++;
  return { ok: true, value: token.value };
}

/**
 * Parses a run of operands joined by `*` and `/`.
 * @param cursor The read position.
 * @param parseGroup Parses the body of a group.
 * @returns Ok with the value, or Err describing the failure.
 */
function term(cursor: Cursor, parseGroup: ParseGroup): Result<number, TuffError> {
  const first = operand(cursor, parseGroup);
  if (!first.ok) return first;
  let value = first.value;

  for (;;) {
    const token = cursor.tokens[cursor.index];

    if (token?.kind !== "op" || (token.op !== "*" && token.op !== "/")) {
      return { ok: true, value };
    }
    cursor.index++;
    const right = operand(cursor, parseGroup);
    if (!right.ok) return right;

    if (token.op === "/" && right.value === 0) {
      return fail({
        kind: "division-by-zero",
        position: token.position,
        message: "The divisor is zero, and division by zero is undefined.",
        fix: "Change the divisor to a non-zero number.",
      });
    }
    const next = token.op === "*" ? value * right.value : Math.trunc(value / right.value);
    if (!Number.isSafeInteger(next)) return overflow(token.position, `${value} ${token.op} ${right.value}`);
    value = next;
  }
}

/**
 * Parses a full expression: terms joined by `+` and `-`.
 * @param cursor The read position.
 * @returns Ok with the value, or Err describing the failure.
 */
function expression(cursor: Cursor): Result<number, TuffError> {
  const first = term(cursor, groupBody);
  if (!first.ok) return first;
  let value = first.value;

  for (;;) {
    const token = cursor.tokens[cursor.index];

    if (token?.kind !== "op" || (token.op !== "+" && token.op !== "-")) {
      return { ok: true, value };
    }
    cursor.index++;
    const right = term(cursor, groupBody);
    if (!right.ok) return right;
    const next = token.op === "+" ? value + right.value : value - right.value;
    if (!Number.isSafeInteger(next)) return overflow(token.position, `${value} ${token.op} ${right.value}`);
    value = next;
  }
}

/**
 * Evaluates tokens with standard precedence: `*` and `/` bind tighter than `+` and `-`.
 * Division truncates toward zero.
 * @param tokens The tokens produced by tokenize.
 * @param sourceLength Length of the original source, used to position end-of-input errors.
 * @returns Ok with the value, or Err describing the failure.
 */
export function evaluate(tokens: Token[], sourceLength: number): Result<number, TuffError> {
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0, scopes: [] };
  const result = program(cursor, expression);
  if (!result.ok) return result;
  const leftover = tokens[cursor.index];
  if (leftover) return invalidSource(
      leftover.position,
      "This token follows a complete expression, so the source has no operator or group to combine it with.",
      "Remove the token, or add the operator or group that should combine with it.",
    );
  return result;
}
