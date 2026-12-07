import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";

/** The set of operator characters recognized by the lexer. */
export type OperatorToken = "+" | "-" | "*" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">=";

/** Mapping from delimiter characters to their token kinds. */
const DELIMITER_MAP: Record<string, "leftParen" | "rightParen" | "leftBrace" | "rightBrace"> = {
  "(": "leftParen",
  ")": "rightParen",
  "{": "leftBrace",
  "}": "rightBrace",
};

/** Mapping from single-character operators to their token values. */
const SINGLE_CHAR_OPERATORS: Record<string, OperatorToken> = {
  "+": "+",
  "-": "-",
  "*": "*",
  "/": "/",
  "%": "%",
  "<": "<",
  ">": ">",
};

/** Mapping from two-character operator sequences to their token values. */
const TWO_CHAR_OPERATORS: Record<string, OperatorToken> = {
  "==": "==",
  "!=": "!=",
  "<=": "<=",
  ">=": ">=",
};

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
export interface OperatorTokenInterface {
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

/** A token representing the 'let' keyword. */
export interface LetKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "let";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'mut' keyword. */
export interface MutKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "mut";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'if' keyword. */
export interface IfKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "if";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'else' keyword. */
export interface ElseKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "else";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'while' keyword. */
export interface WhileKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "while";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a boolean literal. */
export interface BooleanToken {
  /** The discriminant tag for this token type. */
  kind: "boolean";
  /** The boolean value. */
  value: boolean;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing an identifier. */
export interface IdentifierToken {
  /** The discriminant tag for this token type. */
  kind: "identifier";
  /** The identifier name. */
  name: string;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '=' assignment operator. */
export interface AssignToken {
  /** The discriminant tag for this token type. */
  kind: "assign";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a compound assignment operator (+=, -=, *=, /=, %=). */
export interface CompoundAssignToken {
  /** The discriminant tag for this token type. */
  kind: "compoundAssign";
  /** The compound assignment operator. */
  operator: "+" | "-" | "*" | "/" | "%";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the ';' statement separator. */
export interface SemicolonToken {
  /** The discriminant tag for this token type. */
  kind: "semicolon";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '&' reference operator. */
export interface AmpersandToken {
  /** The discriminant tag for this token type. */
  kind: "ampersand";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token produced by the lexer. */
export type Token =
  | NumberToken
  | OperatorTokenInterface
  | LeftParenToken
  | RightParenToken
  | LeftBraceToken
  | RightBraceToken
  | LetKeywordToken
  | MutKeywordToken
  | IfKeywordToken
  | ElseKeywordToken
  | WhileKeywordToken
  | BooleanToken
  | IdentifierToken
  | AssignToken
  | CompoundAssignToken
  | SemicolonToken
  | AmpersandToken;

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
    // Check two-character operators first (e.g., ==, !=, <=, >=)
    const twoCharOp = source.slice(i, i + 2);
    if (twoCharOp in TWO_CHAR_OPERATORS) {
      tokens.push({
        kind: "operator",
        operator: TWO_CHAR_OPERATORS[twoCharOp]!,
        start: i,
        end: i + 2,
      });
      i += 2;
      continue;
    }

    // Check for compound assignment operators before single-character operators
    if (source[i + 1] === "=" && ["+", "-", "*", "/", "%"].includes(ch)) {
      tokens.push({
        kind: "compoundAssign",
        operator: ch as "+" | "-" | "*" | "/" | "%",
        start: i,
        end: i + 2,
      });
      i += 2;
      continue;
    }

    // Check single-character operators
    if (ch in SINGLE_CHAR_OPERATORS) {
      tokens.push({ kind: "operator", operator: SINGLE_CHAR_OPERATORS[ch]!, start: i, end: i + 1 });
      i++;
      continue;
    }

    // Check delimiters via data-driven map
    if (ch in DELIMITER_MAP) {
      tokens.push({ kind: DELIMITER_MAP[ch]!, start: i, end: i + 1 });
      i++;
      continue;
    }

    if (ch === "=") {
      tokens.push({ kind: "assign", start: i, end: i + 1 });
    } else if (ch === ";") {
      tokens.push({ kind: "semicolon", start: i, end: i + 1 });
    } else if (ch === "&") {
      tokens.push({ kind: "ampersand", start: i, end: i + 1 });
    } else if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      let j = i;
      while (
        j < source.length &&
        ((source[j]! >= "a" && source[j]! <= "z") || (source[j]! >= "A" && source[j]! <= "Z"))
      )
        j++;
      const word = source.slice(i, j);
      if (word === "let") {
        tokens.push({ kind: "let", start: i, end: j });
      } else if (word === "mut") {
        tokens.push({ kind: "mut", start: i, end: j });
      } else if (word === "if") {
        tokens.push({ kind: "if", start: i, end: j });
      } else if (word === "else") {
        tokens.push({ kind: "else", start: i, end: j });
      } else if (word === "while") {
        tokens.push({ kind: "while", start: i, end: j });
      } else if (word === "true" || word === "false") {
        tokens.push({ kind: "boolean", value: word === "true", start: i, end: j });
      } else {
        tokens.push({ kind: "identifier", name: word, start: i, end: j });
      }
      i = j;
      continue;
    } else {
      return Err({
        message: `Unexpected character ${JSON.stringify(ch)}`,
        span: { start: i, end: i + 1 },
      });
    }
    i++;
  }
  return Ok(tokens);
}
