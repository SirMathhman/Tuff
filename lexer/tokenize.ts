import { type Result } from "../core/result.ts";
import { invalidSource, overflow, type TuffError } from "../core/tuff-error.ts";

/** A decimal integer literal. */
export interface NumberToken {
  kind: "number";
  value: number;
  position: number;
}
/** An arithmetic operator. */
export interface OpToken {
  kind: "op";
  op: "+" | "-" | "*" | "/";
  position: number;
}
/** A parenthesis used for grouping. */
export interface ParenToken {
  kind: "paren";
  paren: "(" | ")";
  position: number;
}
/** A lexical token. */
export type Token = NumberToken | OpToken | ParenToken;

/** Splits Tuff source into tokens, skipping whitespace. */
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
      if (!Number.isSafeInteger(value)) return overflow(start);
      tokens.push({ kind: "number", value, position: start });
    } else if (c === "+" || c === "-" || c === "*" || c === "/") {
      tokens.push({ kind: "op", op: c, position: i });
      i++;
    } else if (c === "(" || c === ")") {
      tokens.push({ kind: "paren", paren: c, position: i });
      i++;
    } else {
      return invalidSource(i, `Unexpected character "${c}".`);
    }
  }
  return { ok: true, value: tokens };
}
