import type { Result } from "../types.ts";

/** A lexical token. */
export interface Token {
  // ident | number | char | string | punct | eof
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
  "|",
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
  "::",
  ":",
  ",",
];

// The escape sequences a string literal recognizes: each maps the
// character after the backslash to the character it stands for. An
// escape outside this table is a defect.
const STRING_ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "n": "\n",
  "t": "\t",
  "r": "\r",
};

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

// What reading a string literal yields: its unescaped text and the
// position just past its closing quote.
interface StringRead {
  text: string;
  pos: number;
}

/**
 * Reads the string literal starting at its opening quote: the characters
 * run to the closing quote, and a backslash escapes the next character.
 * The text is returned unescaped; the emitter re-escapes it for
 * JavaScript.
 * @param source - the program text
 * @param pos - the index of the opening quote
 * @param offset - the literal's starting offset, named in the defect
 * @returns the unescaped text and the position after the closing quote,
 * or a parse failure
 */
function readStringLiteral(
  source: string,
  pos: number,
  offset: number
): ParseResult<StringRead> {
  pos++; // the opening quote
  let text = "";
  let segment = pos;
  let closed = false;
  while (pos < source.length) {
    const current = source[pos] as string;
    if (current === '"') {
      closed = true;
      pos++;
      break;
    }
    if (current === "\\") {
      const next = source[pos + 1] ?? "";
      const unescaped = STRING_ESCAPES[next];
      if (unescaped === undefined) {
        return fail(
          `The string literal at offset ${offset} contains the unknown escape sequence '\\${next}': Tuff strings escape only \\", \\\\, \\n, \\t, and \\r; replace the unknown escape with a valid one or the character itself`
        );
      }
      text += source.slice(segment, pos) + unescaped;
      pos += 2;
      segment = pos;
      continue;
    }
    pos++;
  }
  if (!closed) {
    return fail(
      `The string literal starting at offset ${offset} is not closed: every string literal ends with a closing double quote before the end of the program; add the closing double quote`
    );
  }
  text += source.slice(segment, pos - 1);
  return { isOk: true, value: { text: text, pos: pos } };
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
    // Comments are trivia and produce no token: a line comment runs to
    // the end of its line, and a block comment runs to its closing */,
    // the first */ closing — block comments do not nest.
    if (source.startsWith("//", pos)) {
      while (pos < source.length && source[pos] !== "\n") {
        pos++;
      }
      continue;
    }
    if (source.startsWith("/*", pos)) {
      const close = source.indexOf("*/", pos + 2);
      if (close === -1) {
        return fail(
          `The block comment starting at offset ${pos} is not closed: every block comment ends with a closing */ before the end of the program; add the closing */`
        );
      }
      pos = close + 2;
      continue;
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
    } else if (char === '"') {
      const read = readStringLiteral(source, pos, offset);
      if (!read.isOk) return fail(read.error.message);
      pos = read.value.pos;
      tokens.push({ kind: "string", text: read.value.text, offset });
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