import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";

export type OperatorToken = "+" | "-" | "*" | "/" | "%";

export type Token =
  { kind: "number"; value: number } | { kind: "operator"; operator: OperatorToken };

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
      tokens.push({ kind: "number", value: Number(source.slice(i, j)) });
      i = j;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%") {
      tokens.push({ kind: "operator", operator: ch });
    } else {
      return Err({ message: `Unexpected character ${JSON.stringify(ch)} at position ${i}` });
    }
    i++;
  }
  return Ok(tokens);
}
