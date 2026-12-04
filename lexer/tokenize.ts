import type { NumberToken, NumSuffix, Token } from "./tokens.ts";
import { type Result } from "../core/result.ts";
import { invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";

/**
 * Splits Tuff source into tokens, skipping whitespace.
 * @param source The Tuff source to split.
 * @returns Ok with the tokens, or Err describing the first invalid character or overflowing literal.
 */
export function tokenize(source: string): Result<Token[], TuffError> {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    if (/\s/.test(source[i] ?? "")) {
      i++;
      continue;
    }
    const scanned = scanToken(source, i);
    if (!scanned.ok) return scanned;
    tokens.push(scanned.value.token);
    i = scanned.value.next;
  }
  return { ok: true, value: tokens };
}

/** One token read from the source, and the index just past it. */
interface Scan {
  /** The token that was read. */
  token: Token;
  /** Index of the first character after the token. */
  next: number;
}

/**
 * Reads the token that starts at a non-whitespace character.
 * @param source The Tuff source.
 * @param i Index of the first character of the token.
 * @returns Ok with the token and the index after it, or Err for an invalid character or overflowing literal.
 */
function scanToken(source: string, i: number): Result<Scan, TuffError> {
  const c = source[i] ?? "";
  if (/\d/.test(c)) return scanNumber(source, i);
  if (/[A-Za-z_]/.test(c)) return { ok: true, value: scanWord(source, i) };

  const pair = twoCharToken(source, i);
  if (pair !== undefined) return { ok: true, value: pair };

  const single = singleCharToken(c, i);
  if (single !== undefined) return { ok: true, value: { token: single, next: i + 1 } };

  if (c === "|") {
    return invalidSource(i, {
      message: 'Found a single "|", which Tuff does not use.',
      context: `the "|" at position ${i}`,
      why: 'Tuff writes logical or as "||", so a single "|" has no meaning.',
      fix: 'Write "||" for logical or, or remove the "|".',
    });
  }
  return invalidSource(i, {
    message: `Unexpected character "${c}".`,
    context: `the character "${c}" at position ${i}`,
    why: "Tuff source may contain only digits, letters, _, + - * /, =, ;, &, !, <, >, parentheses and braces.",
    fix: "Remove the character, or replace it with a permitted one.",
  });
}

/**
 * Reads a decimal integer literal.
 * @param source The Tuff source.
 * @param start Index of the first digit.
 * @returns Ok with the number token, or Err if the literal is outside the safe integer range.
 */
function scanNumber(source: string, start: number): Result<Scan, TuffError> {
  let i = start;
  while (i < source.length && /\d/.test(source[i] ?? "")) i++;
  const value = Number(source.slice(start, i));
  if (!Number.isSafeInteger(value)) return overflow(start, "The number literal");

  // The longest suffix is four characters, so only that much of the rest of the source is examined.
  const suffix = /^(U|I)(8|16|32|64)(?![A-Za-z0-9_])/.exec(source.slice(i, i + 4));

  if (suffix) {
    const token: NumberToken = { kind: "number", value, suffix: suffix[0] as NumSuffix, position: start };
    return { ok: true, value: { token, next: i + suffix[0].length } };
  }
  return { ok: true, value: { token: { kind: "number", value, position: start }, next: i } };
}

/**
 * Reads a name, or one of the keywords that share its spelling.
 * @param source The Tuff source.
 * @param start Index of the first letter or underscore.
 * @returns The keyword or identifier token and the index after it.
 */
function scanWord(source: string, start: number): Scan {
  let i = start;
  while (i < source.length && /[A-Za-z0-9_]/.test(source[i] ?? "")) i++;
  const name = source.slice(start, i);
  const token: Token = name === "let" ? { kind: "let", position: start }
    : name === "mut" ? { kind: "mut", position: start }
    : name === "if" ? { kind: "if", position: start }
    : name === "else" ? { kind: "else", position: start }
    : name === "while" ? { kind: "while", position: start }
    : name === "match" ? { kind: "match", position: start }
    : name === "struct" ? { kind: "struct", position: start }
    : name === "fn" ? { kind: "fn", position: start }
    : name === "case" ? { kind: "case", position: start }
    : name === "enum" ? { kind: "enum", position: start }
    : name === "out" ? { kind: "out", position: start }
    : name === "is" ? { kind: "is", position: start }
    : name === "type" ? { kind: "type", position: start }
    : name === "this" ? { kind: "this", position: start }
    : name === "true" || name === "false" ? { kind: "bool", value: name === "true", position: start }
    : { kind: "identifier", name, position: start };
  return { token, next: i };
}

/**
 * Reads a two-character operator, if one starts at the index.
 * @param source The Tuff source.
 * @param i Index of the first character.
 * @returns The token and the index after it, or undefined if no two-character operator starts here.
 */
function twoCharToken(source: string, i: number): Scan | undefined {
  const pair = source.slice(i, i + 2);

  if (pair === "==" || pair === "!=" || pair === "<=" || pair === ">=") {
    return { token: { kind: "compare", op: pair, position: i }, next: i + 2 };
  }
  if (pair === "&&" || pair === "||") return { token: { kind: "logic", op: pair, position: i }, next: i + 2 };

  if (pair === "+=" || pair === "-=" || pair === "*=" || pair === "/=") {
    return { token: { kind: "compoundAssign", op: pair[0] as "+" | "-" | "*" | "/", position: i }, next: i + 2 };
  }
  if (pair === "=>") return { token: { kind: "arrow", position: i }, next: i + 2 };
  if (pair === "::") return { token: { kind: "doubleColon", position: i }, next: i + 2 };
  return undefined;
}

/**
 * Builds the token for a single-character operator, bracket or punctuation mark.
 * @param c The character.
 * @param position Zero-based index of the character.
 * @returns The token, or undefined if the character is not a single-character token.
 */
function singleCharToken(c: string, position: number): Token | undefined {
  if (c === "+" || c === "-" || c === "*" || c === "/") return { kind: "op", op: c, position };
  if (c === "(" || c === ")") return { kind: "paren", paren: c, position };
  if (c === "{" || c === "}") return { kind: "brace", brace: c, position };
  if (c === "<" || c === ">") return { kind: "compare", op: c, position };
  if (c === "!") return { kind: "not", position };
  if (c === "=") return { kind: "equals", position };
  if (c === ";") return { kind: "semicolon", position };
  if (c === ":") return { kind: "colon", position };
  if (c === "[" || c === "]") return { kind: "bracket", bracket: c, position };
  if (c === ",") return { kind: "comma", position };
  if (c === "&") return { kind: "ampersand", position };
  if (c === ".") return { kind: "dot", position };
  return undefined;
}
