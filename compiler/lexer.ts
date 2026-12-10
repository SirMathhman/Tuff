import type { Result } from "../types.ts";

/** A lexical token. */
export interface Token {
  // ident | number | char | punct | eof
  kind: string;
  text: string;
  offset: number;
}

const PUNCTUATION = [
  "<=",
  ">=",
  "==",
  "!=",
  "!",
  "&&",
  "||",
  ";",
  "{",
  "}",
  "(",
  ")",
  "[",
  "]",
  "=>",
  "=",
  "&",
  "*=",
  "*",
  "+=",
  "+",
  "-=",
  "-",
  "/=",
  "/",
  "%=",
  "%",
  "<",
  ">",
  ".",
  ":",
  ",",
];

/** A parse failure carrying its message. */
export interface ParseError {
  message: string;
}

/**
 * Internal parse results carry a ParseError; the exported boundary converts
 * it to a TuffError. Nothing in this module throws.
 */
export type ParseResult<T> = Result<T, ParseError>;

/**
 * Builds a failed parse result.
 * @param message - what went wrong
 * @returns the failure result
 */
export function fail(message: string): ParseResult<never> {
  return { isOk: false, error: { message } };
}

/**
 * Tokenizes Tuff source text.
 * @param source - the program text
 * @returns the token list, or a parse error
 */
export function tokenize(source: string): ParseResult<Token[]> {
  let pos = 0;
  const tokens: Token[] = [];

  function skipWhitespace(): void {
    while (pos < source.length && /\s/.test(source[pos] as string)) {
      pos++;
    }
  }

  for (;;) {
    skipWhitespace();
    if (pos >= source.length) {
      tokens.push({ kind: "eof", text: "", offset: pos });
      return { isOk: true, value: tokens };
    }
    const offset = pos;
    const char = source[pos] as string;
    if (/[A-Za-z_]/.test(char)) {
      const start = pos;
      while (
        pos < source.length &&
        /[A-Za-z0-9_]/.test(source[pos] as string)
      ) {
        pos++;
      }
      tokens.push({ kind: "ident", text: source.slice(start, pos), offset });
    } else if (/[0-9]/.test(char)) {
      const start = pos;
      pos++;
      while (pos < source.length && /[0-9]/.test(source[pos] as string)) {
        pos++;
      }
      if (source[pos] === "." && /[0-9]/.test(source[pos + 1] ?? "")) {
        pos++;
        while (pos < source.length && /[0-9]/.test(source[pos] as string)) {
          pos++;
        }
      }
      // An attached type suffix belongs to the literal: 100U8 lexes as one
      // token; the parser validates the suffix against its type and strips it.
      if (pos < source.length && /[A-Za-z_]/.test(source[pos] as string)) {
        pos++;
        while (
          pos < source.length &&
          /[A-Za-z0-9_]/.test(source[pos] as string)
        ) {
          pos++;
        }
      }
      tokens.push({
        kind: "number",
        text: source.slice(start, pos),
        offset,
      });
    } else if (char === "'") {
      pos++;
      const start = pos;
      while (pos < source.length && source[pos] !== "'") {
        pos++;
      }
      if (pos >= source.length) {
        return fail(
          `Unexpected character ''' at offset ${offset}: the character literal is not closed`
        );
      }
      const charText = source.slice(start, pos);
      pos++;
      tokens.push({ kind: "char", text: charText, offset });
    } else {
      const punct = PUNCTUATION.find((p) => source.startsWith(p, pos));
      if (punct === undefined) {
        return fail(`Unexpected character '${char}' at offset ${offset}`);
      }
      pos += punct.length;
      tokens.push({ kind: "punct", text: punct, offset });
    }
  }
}