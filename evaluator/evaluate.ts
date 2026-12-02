import { type Result } from "../core/result.ts";
import { fail, invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";
import type { Token } from "../lexer/tokenize.ts";

/** Deepest allowed parenthesis nesting. Deeper input returns an error instead of exhausting the stack. */
const MAX_NESTING = 1000;

/** Read position over the token list. */
interface Cursor {
  tokens: Token[];
  index: number;
  sourceLength: number;
  depth: number;
}

/** Parses one expression starting at the cursor. Passed in so operand does not import the expression parser. */
type Parse = (cursor: Cursor) => Result<number, TuffError>;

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
 * Reports whether a token is the given closing character.
 * @param token The token to check, if any.
 * @param closer The closing character the group requires.
 * @returns True if the token is that closing character.
 */
function isCloser(token: Token | undefined, closer: ")" | "}"): boolean {
  if (token?.kind === "paren") return token.paren === closer;
  return token?.kind === "brace" && token.brace === closer;
}

function operand(cursor: Cursor, parseExpression: Parse): Result<number, TuffError> {
  const token = cursor.tokens[cursor.index];
  const closer = closerFor(token);
  if (token && closer) {
    if (cursor.depth >= MAX_NESTING) {
      return invalidSource(token.position, "Groups are nested too deeply.");
    }
    cursor.index++;
    cursor.depth++;
    const inner = parseExpression(cursor);
    cursor.depth--;
    if (!inner.ok) return inner;
    const close = cursor.tokens[cursor.index];
    if (!isCloser(close, closer)) {
      return invalidSource(
        close?.position ?? cursor.sourceLength,
        `Expected '${closer}' to close the group opened at position ${token.position}.`,
      );
    }
    cursor.index++;
    return inner;
  }
  if (token?.kind !== "number") {
    return invalidSource(token?.position ?? cursor.sourceLength, "Expected a number.");
  }
  cursor.index++;
  return { ok: true, value: token.value };
}

function term(cursor: Cursor, parseExpression: Parse): Result<number, TuffError> {
  const first = operand(cursor, parseExpression);
  if (!first.ok) return first;
  let value = first.value;
  for (;;) {
    const token = cursor.tokens[cursor.index];
    if (token?.kind !== "op" || (token.op !== "*" && token.op !== "/")) {
      return { ok: true, value };
    }
    cursor.index++;
    const right = operand(cursor, parseExpression);
    if (!right.ok) return right;
    if (token.op === "/" && right.value === 0) {
      return fail({ kind: "division-by-zero", position: token.position, message: "Division by zero." });
    }
    const next = token.op === "*" ? value * right.value : Math.trunc(value / right.value);
    if (!Number.isSafeInteger(next)) return overflow(token.position);
    value = next;
  }
}

function expression(cursor: Cursor): Result<number, TuffError> {
  const first = term(cursor, expression);
  if (!first.ok) return first;
  let value = first.value;
  for (;;) {
    const token = cursor.tokens[cursor.index];
    if (token?.kind !== "op" || (token.op !== "+" && token.op !== "-")) {
      return { ok: true, value };
    }
    cursor.index++;
    const right = term(cursor, expression);
    if (!right.ok) return right;
    const next = token.op === "+" ? value + right.value : value - right.value;
    if (!Number.isSafeInteger(next)) return overflow(token.position);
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
  const cursor: Cursor = { tokens, index: 0, sourceLength, depth: 0 };
  const result = expression(cursor);
  if (!result.ok) return result;
  const leftover = tokens[cursor.index];
  if (leftover) return invalidSource(leftover.position, "Unexpected token.");
  return result;
}
