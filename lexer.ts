import type { TuffError } from "./errors.ts";
import type { Result } from "./result.ts";

/**
 * A lexical token.
 *
 * @purpose The unit of source the parser consumes.
 */
export interface Token {
  type:
    | "INT"
    | "PLUS"
    | "MINUS"
    | "MULTIPLY"
    | "DIVIDE"
    | "LPAREN"
    | "RPAREN"
    | "LBRACE"
    | "RBRACE"
    | "EOF";
  value?: string;
  position: number;
}

/**
 * Scans Tuff source into a stream of tokens.
 *
 * @param source - The source text to lex.
 * @returns The token stream on success, or a lex diagnostic on the first invalid character.
 * @purpose Converts raw source text into the token stream the parser consumes.
 */
export function lex(source: string): Result<Token[], TuffError> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "+") {
      tokens.push({ type: "PLUS", position: i });
      i += 1;
    } else if (ch === "-") {
      tokens.push({ type: "MINUS", position: i });
      i += 1;
    } else if (ch === "*") {
      tokens.push({ type: "MULTIPLY", position: i });
      i += 1;
    } else if (ch === "/") {
      tokens.push({ type: "DIVIDE", position: i });
      i += 1;
    } else if (ch === "(") {
      tokens.push({ type: "LPAREN", position: i });
      i += 1;
    } else if (ch === ")") {
      tokens.push({ type: "RPAREN", position: i });
      i += 1;
    } else if (ch === "{") {
      tokens.push({ type: "LBRACE", position: i });
      i += 1;
    } else if (ch === "}") {
      tokens.push({ type: "RBRACE", position: i });
      i += 1;
    } else if (ch >= "0" && ch <= "9") {
      const start = i;
      while (i < source.length && source[i] >= "0" && source[i] <= "9") {
        i += 1;
      }
      tokens.push({ type: "INT", value: source.slice(start, i), position: start });
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
    } else {
      return {
        ok: false,
        error: {
          kind: "lex",
          message: `unexpected character ${JSON.stringify(ch)}`,
          position: i,
          hint: "use only digits, + - * / ( ) { } and whitespace",
        },
      };
    }
  }
  tokens.push({ type: "EOF", position: source.length });
  return { ok: true, value: tokens };
}
