import { type Result } from "../core/result.ts";
import { invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";

/** A decimal integer literal. */
export interface NumberToken {
  /** Discriminant for number tokens. */
  kind: "number";
  /** The integer value of the literal. */
  value: number;
  /** Zero-based index where the literal starts. */
  position: number;
}
/** An arithmetic operator. */
export interface OpToken {
  /** Discriminant for operator tokens. */
  kind: "op";
  /** The operator character. */
  op: "+" | "-" | "*" | "/";
  /** Zero-based index of the operator. */
  position: number;
}
/** A parenthesis used for grouping. */
export interface ParenToken {
  /** Discriminant for parenthesis tokens. */
  kind: "paren";
  /** The parenthesis character. */
  paren: "(" | ")";
  /** Zero-based index of the parenthesis. */
  position: number;
}
/** A brace used for grouping. */
export interface BraceToken {
  /** Discriminant for brace tokens. */
  kind: "brace";
  /** The brace character. */
  brace: "{" | "}";
  /** Zero-based index of the brace. */
  position: number;
}
/** A lexical token. */
export type Token = NumberToken | OpToken | ParenToken | BraceToken;

/**
 * Splits Tuff source into tokens, skipping whitespace.
 * @param source The Tuff source to split.
 * @returns Ok with the tokens, or Err describing the first invalid character or overflowing literal.
 */
export function tokenize(source: string): Result<Token[], TuffError> {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const c = source[i] ?? "";

    if (/\s/.test(c)) {
      i++;
    } else if (/\d/.test(c)) {
      const start = i;
      while (i < source.length && /\d/.test(source[i] ?? "")) i++;
      const value = Number(source.slice(start, i));
      if (!Number.isSafeInteger(value)) return overflow(start, "The number literal");
      tokens.push({ kind: "number", value, position: start });
    } else if (c === "+" || c === "-" || c === "*" || c === "/") {
      tokens.push({ kind: "op", op: c, position: i });
      i++;
    } else if (c === "(" || c === ")") {
      tokens.push({ kind: "paren", paren: c, position: i });
      i++;
    } else if (c === "{" || c === "}") {
      tokens.push({ kind: "brace", brace: c, position: i });
      i++;
    } else {
      return invalidSource(
        i,
        `Unexpected character "${c}". Only digits, + - * /, parentheses and braces are allowed.`,
        "Remove the character, or replace it with a permitted one.",
      );
    }
  }
  return { ok: true, value: tokens };
}
