import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { isIntegerTypeName, type IntegerTypeName } from "../type-names.ts";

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

/** Mapping from two-character punctuation sequences to their token kinds. */
const TWO_CHAR_PUNCTUATION: Record<string, "arrow"> = {
  "=>": "arrow",
};

/** Mapping from keyword words to their token kinds. */
const KEYWORD_MAP: Record<
  string,
  | "let"
  | "mut"
  | "if"
  | "else"
  | "while"
  | "break"
  | "continue"
  | "match"
  | "case"
  | "is"
  | "fn"
  | "struct"
> = {
  let: "let",
  mut: "mut",
  if: "if",
  else: "else",
  while: "while",
  break: "break",
  continue: "continue",
  match: "match",
  case: "case",
  is: "is",
  fn: "fn",
  struct: "struct",
};

/** Characters that map directly to single-character token kinds. */
const PUNCTUATION_MAP: Record<
  string,
  "assign" | "semicolon" | "ampersand" | "colon" | "comma" | "leftBracket" | "rightBracket" | "dot"
> = {
  "=": "assign",
  ";": "semicolon",
  "&": "ampersand",
  ":": "colon",
  ",": "comma",
  "[": "leftBracket",
  "]": "rightBracket",
  ".": "dot",
};

/** The escape sequences a character literal recognizes, mapped to their code points. */
const CHAR_ESCAPES: Record<string, number> = {
  n: 10,
  r: 13,
  t: 9,
  "\\": 92,
  "'": 39,
  "0": 0,
};

/** The escape sequences a string literal recognizes: the character escapes plus an escaped double quote. */
const STRING_ESCAPES: Record<string, number> = {
  ...CHAR_ESCAPES,
  '"': 34,
};

/** A token representing a numeric literal. */
export interface NumberToken {
  /** The discriminant tag for this token type. */
  kind: "number";
  /** The numeric value. */
  value: number;
  /** The suffixed integer type name written directly after the digits, if any. */
  suffix?: IntegerTypeName;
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

/** A token representing the 'break' keyword. */
export interface BreakKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "break";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'continue' keyword. */
export interface ContinueKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "continue";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'match' keyword. */
export interface MatchKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "match";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'case' keyword. */
export interface CaseKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "case";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'is' keyword. */
export interface IsKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "is";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '=>' arm separator. */
export interface ArrowToken {
  /** The discriminant tag for this token type. */
  kind: "arrow";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '_' wildcard pattern. */
export interface WildcardToken {
  /** The discriminant tag for this token type. */
  kind: "wildcard";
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

/** A token representing a character literal, such as 'a' or '\n'. */
export interface CharToken {
  /** The discriminant tag for this token type. */
  kind: "char";
  /** The Unicode code point of the written character. */
  value: number;
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a string literal, such as "hello". */
export interface StringToken {
  /** The discriminant tag for this token type. */
  kind: "string";
  /** The decoded text of the written string. */
  value: string;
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

/** A token representing the ':' annotation separator. */
export interface ColonToken {
  /** The discriminant tag for this token type. */
  kind: "colon";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the ',' argument separator. */
export interface CommaToken {
  /** The discriminant tag for this token type. */
  kind: "comma";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'fn' keyword. */
export interface FnKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "fn";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a '[' array or index opener. */
export interface LeftBracketToken {
  /** The discriminant tag for this token type. */
  kind: "leftBracket";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing a ']' array or index closer. */
export interface RightBracketToken {
  /** The discriminant tag for this token type. */
  kind: "rightBracket";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the 'struct' keyword. */
export interface StructKeywordToken {
  /** The discriminant tag for this token type. */
  kind: "struct";
  /** The starting position in the source. */
  start: number;
  /** The ending position in the source. */
  end: number;
}

/** A token representing the '.' field separator. */
export interface DotToken {
  /** The discriminant tag for this token type. */
  kind: "dot";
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
  | BreakKeywordToken
  | ContinueKeywordToken
  | MatchKeywordToken
  | CaseKeywordToken
  | IsKeywordToken
  | ArrowToken
  | WildcardToken
  | BooleanToken
  | CharToken
  | StringToken
  | IdentifierToken
  | AssignToken
  | CompoundAssignToken
  | SemicolonToken
  | AmpersandToken
  | ColonToken
  | CommaToken
  | FnKeywordToken
  | StructKeywordToken
  | DotToken
  | LeftBracketToken
  | RightBracketToken;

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

    const scanned =
      scanOperator(source, i) ??
      scanTwoCharPunctuation(source, i) ??
      scanDelimiter(source, i) ??
      scanPunctuation(ch, i);
    if (scanned) {
      tokens.push(scanned.token);
      i = scanned.end;
      continue;
    }

    if (ch === "'") {
      const charLit = scanCharLiteral(source, i);
      if (!charLit.ok) return charLit;
      tokens.push(charLit.value.token);
      i = charLit.value.end;
      continue;
    }

    if (ch === '"') {
      const strLit = scanStringLiteral(source, i);
      if (!strLit.ok) return strLit;
      tokens.push(strLit.value.token);
      i = strLit.value.end;
      continue;
    }

    // '_' is the match wildcard unless it starts a longer identifier like '_foo'.
    if (ch === "_" && !/[A-Za-z0-9_]/.test(source[i + 1] ?? "")) {
      tokens.push({ kind: "wildcard", start: i, end: i + 1 });
      i++;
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
      const end = scanSuffix(source, i, digits, tokens);
      i = end;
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
 * Scans a two-character punctuation sequence (=>) via the data-driven map.
 * @param source - The source text.
 * @param i - The current position.
 * @returns The scanned token or undefined if no punctuation matches.
 */
function scanTwoCharPunctuation(source: string, i: number): ScannedToken | undefined {
  const seq = source.slice(i, i + 2);
  if (seq in TWO_CHAR_PUNCTUATION) {
    return { token: { kind: TWO_CHAR_PUNCTUATION[seq]!, start: i, end: i + 2 }, end: i + 2 };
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
 * Scans a character literal starting at the opening quote: exactly one
 * character or one recognized escape sequence, closed by a matching quote.
 * @param source - The source text.
 * @param i - The position of the opening quote.
 * @returns The scanned token, or a diagnostic for a malformed literal.
 */
function scanCharLiteral(source: string, i: number): Result<ScannedToken, Diagnostic> {
  let p = i + 1;
  if (source[p] === "'") {
    return Err(
      diagnostic(
        "Empty character literal",
        "a character literal must contain exactly one character",
        "place one character, or one escape sequence, between the quotes",
        { start: i, end: i + 2 },
      ),
    );
  }

  let value: number;
  if (source[p] === "\\") {
    const escape = source[p + 1];
    if (escape === undefined || !Object.hasOwn(CHAR_ESCAPES, escape)) {
      return Err(
        diagnostic(
          `Unknown escape sequence \\${escape ?? ""}`,
          "only \\n, \\r, \\t, \\\\, \\', and \\0 are recognized escapes",
          "use one of the supported escapes or write the character itself",
          { start: p, end: p + 2 },
        ),
      );
    }
    value = CHAR_ESCAPES[escape]!;
    p += 2;
  } else {
    const codePoint = source.codePointAt(p)!;
    value = codePoint;
    p += codePoint > 0xffff ? 2 : 1;
  }

  if (p >= source.length) {
    return Err(
      diagnostic(
        "Unterminated character literal",
        "the opening quote was never closed before the end of the source",
        "add a closing single quote",
        { start: i, end: source.length },
      ),
    );
  }
  if (source[p] !== "'") {
    return Err(
      diagnostic(
        "Character literal is longer than one character",
        "a character literal must contain exactly one character",
        "write each character as its own literal",
        { start: i, end: p + 1 },
      ),
    );
  }
  return Ok({ token: { kind: "char", value, start: i, end: p + 1 }, end: p + 1 });
}

/**
 * Scans a string literal starting at the opening double quote: any run of
 * characters and recognized escape sequences, closed by a matching quote. An
 * empty literal is legal and denotes the empty string.
 * @param source - The source text.
 * @param i - The position of the opening quote.
 * @returns The scanned token, or a diagnostic for a malformed literal.
 */
function scanStringLiteral(source: string, i: number): Result<ScannedToken, Diagnostic> {
  let p = i + 1;
  let value = "";
  while (p < source.length && source[p] !== '"') {
    if (source[p] === "\\") {
      const escape = source[p + 1];
      if (escape === undefined || !Object.hasOwn(STRING_ESCAPES, escape)) {
        return Err(
          diagnostic(
            `Unknown escape sequence \\${escape ?? ""}`,
            "only \\n, \\r, \\t, \\\\, \\', \\\", and \\0 are recognized escapes",
            "use one of the supported escapes or write the character itself",
            { start: p, end: p + 2 },
          ),
        );
      }
      value += String.fromCodePoint(STRING_ESCAPES[escape]!);
      p += 2;
      continue;
    }
    const codePoint = source.codePointAt(p)!;
    value += String.fromCodePoint(codePoint);
    p += codePoint > 0xffff ? 2 : 1;
  }
  if (p >= source.length) {
    return Err(
      diagnostic(
        "Unterminated string literal",
        "the opening double quote was never closed before the end of the source",
        "add a closing double quote",
        { start: i, end: source.length },
      ),
    );
  }
  return Ok({ token: { kind: "string", value, start: i, end: p + 1 }, end: p + 1 });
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
 * Emits a number token for the scanned digits, attaching an immediately
 * following word as a type suffix when it names a suffixed integer type.
 * @param source - The source text.
 * @param start - The digits' start position.
 * @param digits - The scanned digit run.
 * @param tokens - The token stream receiving the number token.
 * @returns The source position just past the emitted token.
 */
function scanSuffix(source: string, start: number, digits: string, tokens: Token[]): number {
  const afterDigits = start + digits.length;
  const next = source[afterDigits];
  if (next !== undefined && /[A-Za-z_]/.test(next)) {
    const word = scanWord(source, afterDigits);
    if (isIntegerTypeName(word)) {
      tokens.push({
        kind: "number",
        value: Number(digits),
        suffix: word,
        start,
        end: afterDigits + word.length,
      });
      return afterDigits + word.length;
    }
  }
  tokens.push({ kind: "number", value: Number(digits), start, end: afterDigits });
  return afterDigits;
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
