import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";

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

/** Mapping from keyword words to their token kinds. */
const KEYWORD_MAP: Record<string, "let" | "mut" | "if" | "else" | "while"> = {
  let: "let",
  mut: "mut",
  if: "if",
  else: "else",
  while: "while",
};

/** Characters that map directly to single-character token kinds. */
const PUNCTUATION_MAP: Record<string, "assign" | "semicolon" | "ampersand"> = {
  "=": "assign",
  ";": "semicolon",
  "&": "ampersand",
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

    const scanned = scanOperator(source, i) ?? scanDelimiter(source, i) ?? scanPunctuation(ch, i);
    if (scanned) {
      tokens.push(scanned.token);
      i = scanned.end;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const word = scanWord(source, i);
      tokens.push(wordToToken(word, i));
      i += word.length;
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      const digits = scanDigits(source, i);
      tokens.push({ kind: "number", value: Number(digits), start: i, end: i + digits.length });
      i += digits.length;
      continue;
    }

    return Err(
      diagnostic(
        `Unexpected character ${JSON.stringify(ch)}`,
        "it is not part of the Tuff language",
        "remove or replace it",
        { start: i, end: i + 1 },
      ),
    );
  }
  return Ok(tokens);
}

/** A scanned token and the source position immediately after it. */
interface ScannedToken {
  /** The token to emit. */
  token: Token;
  /** The source index just past the token. */
  end: number;
}

/**
 * Scans an operator at the given position: two-character operators first, then
 * compound assignment operators, then single-character operators.
 * @param source - The source text.
 * @param i - The current position.
 * @returns The scanned token or undefined if no operator matches.
 */
function scanOperator(source: string, i: number): ScannedToken | undefined {
  const twoCharOp = source.slice(i, i + 2);
  if (twoCharOp in TWO_CHAR_OPERATORS) {
    return {
      token: { kind: "operator", operator: TWO_CHAR_OPERATORS[twoCharOp]!, start: i, end: i + 2 },
      end: i + 2,
    };
  }

  const ch = source[i]!;
  // Compound assignment operators must be checked before single-character operators
  if (source[i + 1] === "=" && ["+", "-", "*", "/", "%"].includes(ch)) {
    return {
      token: {
        kind: "compoundAssign",
        operator: ch as "+" | "-" | "*" | "/" | "%",
        start: i,
        end: i + 2,
      },
      end: i + 2,
    };
  }

  if (ch in SINGLE_CHAR_OPERATORS) {
    return {
      token: { kind: "operator", operator: SINGLE_CHAR_OPERATORS[ch]!, start: i, end: i + 1 },
      end: i + 1,
    };
  }
  return undefined;
}

/**
 * Scans a delimiter character via the data-driven map.
 * @param source - The source text.
 * @param i - The current position.
 * @returns The scanned token or undefined if no delimiter matches.
 */
function scanDelimiter(source: string, i: number): ScannedToken | undefined {
  const ch = source[i]!;
  if (ch in DELIMITER_MAP) {
    return { token: { kind: DELIMITER_MAP[ch]!, start: i, end: i + 1 }, end: i + 1 };
  }
  return undefined;
}

/**
 * Scans a punctuation character (=, ;, &) via the data-driven map.
 * @param ch - The current character.
 * @param i - The current position.
 * @returns The scanned token or undefined if no punctuation matches.
 */
function scanPunctuation(ch: string, i: number): ScannedToken | undefined {
  if (ch in PUNCTUATION_MAP) {
    return { token: { kind: PUNCTUATION_MAP[ch]!, start: i, end: i + 1 }, end: i + 1 };
  }
  return undefined;
}

/**
 * Scans an identifier or keyword: letters, digits, and underscores.
 * @param source - The source text.
 * @param i - The current position.
 * @returns The scanned word.
 */
function scanWord(source: string, i: number): string {
  let j = i;
  while (j < source.length && /[A-Za-z0-9_]/.test(source[j]!)) j++;
  return source.slice(i, j);
}

/**
 * Scans a run of digit characters starting at the given position.
 * @param source - The source text.
 * @param i - The current position.
 * @returns The scanned digits.
 */
function scanDigits(source: string, i: number): string {
  let j = i;
  while (j < source.length && source[j]! >= "0" && source[j]! <= "9") j++;
  return source.slice(i, j);
}

/**
 * Converts a scanned word into its token: keyword, boolean literal, or identifier.
 * @param word - The scanned word.
 * @param start - The word's start position in the source.
 * @returns The corresponding token.
 */
function wordToToken(word: string, start: number): Token {
  const end = start + word.length;
  if (Object.hasOwn(KEYWORD_MAP, word)) {
    return { kind: KEYWORD_MAP[word]!, start, end };
  }
  if (word === "true" || word === "false") {
    return { kind: "boolean", value: word === "true", start, end };
  }
  return { kind: "identifier", name: word, start, end };
}
