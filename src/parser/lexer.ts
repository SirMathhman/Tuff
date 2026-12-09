import type { OperatorToken, Token } from "./tokens.ts";
import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { isFloatTypeName, isIntegerTypeName, type NumericTypeName } from "../type-names.ts";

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
  "!": "!",
  "|": "|",
};

/** Mapping from two-character operator sequences to their token values. */
const TWO_CHAR_OPERATORS: Record<string, OperatorToken> = {
  "==": "==",
  "!=": "!=",
  "<=": "<=",
  ">=": ">=",
  "&&": "&&",
  "||": "||",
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
  | "for"
  | "in"
  | "break"
  | "continue"
  | "match"
  | "case"
  | "is"
  | "fn"
  | "struct"
  | "type"
> = {
  let: "let",
  mut: "mut",
  if: "if",
  else: "else",
  while: "while",
  for: "for",
  in: "in",
  break: "break",
  continue: "continue",
  match: "match",
  case: "case",
  is: "is",
  fn: "fn",
  struct: "struct",
  type: "type",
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

    // '//' and '/*' open comments wherever they appear; a '/' followed by
    // anything else is the division operator, dispatched below.
    if (opensComment(source, i)) {
      const comment = scanComment(source, i);
      if (!comment.ok) return comment;
      i = comment.value;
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

    const quoted = scanQuotedLiteral(source, i, ch);
    if (!quoted.ok) return quoted;
    if (quoted.value !== undefined) {
      tokens.push(quoted.value.token);
      i = quoted.value.end;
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
      // After a '.', a number is a member name or a tuple index, never a
      // float literal: 't.0.1' indexes twice, and the second '1' is no
      // fraction of the first index.
      const afterDot = tokens[tokens.length - 1]?.kind === "dot";
      const scanned = scanNumber(source, i, tokens, afterDot);
      if (!scanned.ok) return scanned;
      i = scanned.value;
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
 * Tests whether a position opens a comment: a slash followed by another
 * slash or by a star.
 * @param source - The source text.
 * @param i - The position to test.
 * @returns True when a comment opener starts at the position.
 */
function opensComment(source: string, i: number): boolean {
  return source[i] === "/" && (source[i + 1] === "/" || source[i + 1] === "*");
}

/**
 * Scans the comment opened at the given position: '//' runs to the newline or
 * the end of the source, and '/*' runs until a star followed by a slash
 * closes it. Multi-line comments do not nest — the first close ends the
 * comment, so the text after it lexes as ordinary source. The caller has
 * checked that the position opens a comment.
 * @param source - The source text.
 * @param i - The position of the opening slash.
 * @returns The source position just past the comment, or a diagnostic for a
 * multi-line comment never closed.
 */
function scanComment(source: string, i: number): Result<number, Diagnostic> {
  if (source[i + 1] === "/") {
    let p = i + 2;
    while (p < source.length && source[p] !== "\n") p++;
    return Ok(p);
  }
  let p = i + 2;
  while (p < source.length) {
    if (source[p] === "*" && source[p + 1] === "/") return Ok(p + 2);
    p++;
  }
  return Err(
    diagnostic(
      "Unterminated multi-line comment",
      "the opening /* was never closed before the end of the source",
      "add a closing */",
      { start: i, end: source.length },
    ),
  );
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
  const compoundCandidates: readonly ("+" | "-" | "*" | "/" | "%")[] = ["+", "-", "*", "/", "%"];
  const compound = compoundCandidates.find((candidate) => candidate === ch);
  if (source[i + 1] === "=" && compound !== undefined) {
    return {
      token: { kind: "compoundAssign", operator: compound, start: i, end: i + 2 },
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
 * Scans a character or string literal when the current character opens one:
 * the quote character decides which scanner runs, and any other character
 * yields no literal.
 * @param source - The source text.
 * @param i - The position of the quote.
 * @param ch - The character at the position.
 * @returns The scanned literal, or undefined when the character opens
 * neither, or a diagnostic for a malformed literal.
 */
function scanQuotedLiteral(
  source: string,
  i: number,
  ch: string,
): Result<ScannedToken | undefined, Diagnostic> {
  if (ch === "'") return scanCharLiteral(source, i);
  if (ch === '"') return scanStringLiteral(source, i);
  return Ok(undefined);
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
 * Scans a numeric literal starting at its first digit: a digit run, an
 * optional '.' followed by at least one fractional digit, and an immediately
 * following word as a type suffix when it names a numeric type. A fractional
 * literal may carry only a float suffix, and a float suffix marks the literal
 * as float-form even when no fraction is written. A '.' that no fractional
 * digit follows stays out of the literal, so '13.length' still lexes as a
 * number, a dot, and a word. When the literal directly follows a '.', no
 * fraction is scanned: the digits are a member name or tuple index there, as
 * in the two indexes of 't.0.1'.
 * @param source - The source text.
 * @param i - The position of the first digit.
 * @param tokens - The token stream receiving the number token.
 * @param afterDot - Whether the number directly follows a '.' token.
 * @returns The source position just past the emitted token, or a diagnostic
 * for a fractional literal suffixed with an integer width.
 */
function scanNumber(
  source: string,
  i: number,
  tokens: Token[],
  afterDot: boolean,
): Result<number, Diagnostic> {
  const intDigits = scanDigits(source, i);
  let p = i + intDigits.length;
  let fraction = "";
  if (
    !afterDot &&
    source[p] === "." &&
    source[p + 1] !== undefined &&
    source[p + 1]! >= "0" &&
    source[p + 1]! <= "9"
  ) {
    p += 1;
    fraction = scanDigits(source, p);
    p += fraction.length;
  }
  let suffix: NumericTypeName | undefined;
  let end = p;
  const next = source[p];
  if (next !== undefined && /[A-Za-z_]/.test(next)) {
    const word = scanWord(source, p);
    if (isIntegerTypeName(word) || isFloatTypeName(word)) {
      if (fraction !== "" && isIntegerTypeName(word)) {
        return Err(
          diagnostic(
            `A fractional literal cannot carry the integer width suffix '${word}'`,
            "only the float widths 'F32' and 'F64' suffix a literal written with a fractional part",
            "suffix it with 'F32' or 'F64', or drop the fractional part",
            { start: p, end: p + word.length },
          ),
        );
      }
      suffix = word;
      end = p + word.length;
    }
  }
  const isFloat = fraction !== "" || (suffix !== undefined && isFloatTypeName(suffix));
  const text = fraction === "" ? intDigits : `${intDigits}.${fraction}`;
  tokens.push({
    kind: "number",
    value: Number(text),
    ...(suffix === undefined ? {} : { suffix }),
    ...(isFloat ? { isFloat: true } : {}),
    start: i,
    end,
  });
  return Ok(end);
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
