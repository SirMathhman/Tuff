import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";

/** The set of operator characters recognized by the lexer. */
export type OperatorToken = "+" | "-" | "*" | "/" | "%";

/** A token produced by the lexer: either a number or an operator. */
export type Token =
  | { kind: "number"; value: number; start: number; end: number }
  | { kind: "operator"; operator: OperatorToken; start: number; end: number };

/**
 * Tokenizes a source string into an array of tokens or returns a diagnostic error.
 * @param source - The source code to tokenize.
 * @returns A result containing either an array of tokens or a diagnostic error.
 */
export function tokenize(source: string): Result<Token[], Diagnostic> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let j = i;
      while (j < source.length && source[j]! >= "0" && source[j]! <= "9") j++;
      tokens.push({ kind: "number", value: Number(source.slice(i, j)), start: i, end: j });
      i = j;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%") {
      tokens.push({ kind: "operator", operator: ch, start: i, end: i + 1 });
    } else {
      return Err({ message: `Unexpected character ${JSON.stringify(ch)} at position ${i}` });
    }
    i++;
  }
  return Ok(tokens);
}
