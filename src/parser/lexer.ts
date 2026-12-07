import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";

/** The set of operator characters recognized by the lexer. */
export type OperatorToken = "+" | "-" | "*" | "/" | "%";

/** A token representing a numeric literal. */
export interface NumberToken {
  /** The discriminant tag for this token type. */
  kind: "number";
  /** The numeric value. */
  value: number;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing an operator. */
export interface OperatorNode {
  /** The discriminant tag for this token type. */
  kind: "operator";
  /** The operator character. */
  operator: OperatorToken;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a left parenthesis. */
export interface LeftParenToken {
  /** The discriminant tag for this token type. */
  kind: "leftParen";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a right parenthesis. */
export interface RightParenToken {
  /** The discriminant tag for this token type. */
  kind: "rightParen";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a left brace. */
export interface LeftBraceToken {
  /** The discriminant tag for this token type. */
  kind: "leftBrace";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a right brace. */
export interface RightBraceToken {
  /** The discriminant tag for this token type. */
  kind: "rightBrace";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token produced by the lexer: either a number, operator, parenthesis, or brace. */
export type Token =
  NumberToken | OperatorNode | LeftParenToken | RightParenToken | LeftBraceToken | RightBraceToken;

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
    } else if (ch === "(") {
      tokens.push({ kind: "leftParen", start: i, end: i + 1 });
    } else if (ch === ")") {
      tokens.push({ kind: "rightParen", start: i, end: i + 1 });
    } else if (ch === "{") {
      tokens.push({ kind: "leftBrace", start: i, end: i + 1 });
    } else if (ch === "}") {
      tokens.push({ kind: "rightBrace", start: i, end: i + 1 });
    } else {
      return Err({ message: `Unexpected character ${JSON.stringify(ch)} at position ${i}` });
    }
    i++;
  }
  return Ok(tokens);
}
