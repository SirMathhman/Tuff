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
/** A name that a let declaration binds or an expression refers to. */
export interface IdentifierToken {
  /** Discriminant for identifier tokens. */
  kind: "identifier";
  /** The name as written in the source. */
  name: string;
  /** Zero-based index where the name starts. */
  position: number;
}
/** The reserved word that starts a declaration. */
export interface LetToken {
  /** Discriminant for let tokens. */
  kind: "let";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The reserved word that makes a declared name assignable. */
export interface MutToken {
  /** Discriminant for mut tokens. */
  kind: "mut";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The equals sign that separates a declared name from its value. */
export interface EqualsToken {
  /** Discriminant for equals tokens. */
  kind: "equals";
  /** Zero-based index of the equals sign. */
  position: number;
}
/** The `+=` that adds a value to a let mut name. */
export interface CompoundAssignToken {
  /** Discriminant for compound assignment tokens. */
  kind: "compoundAssign";
  /** The operator the assignment applies, which is always addition. */
  op: "+";
  /** Zero-based index of the plus sign. */
  position: number;
}
/** The semicolon that ends a declaration. */
export interface SemicolonToken {
  /** Discriminant for semicolon tokens. */
  kind: "semicolon";
  /** Zero-based index of the semicolon. */
  position: number;
}
/** The ampersand that starts a reference. */
export interface AmpersandToken {
  /** Discriminant for ampersand tokens. */
  kind: "ampersand";
  /** Zero-based index of the ampersand. */
  position: number;
}
/** A boolean literal, `true` or `false`. */
export interface BoolToken {
  /** Discriminant for boolean tokens. */
  kind: "bool";
  /** The value of the literal. */
  value: boolean;
  /** Zero-based index where the literal starts. */
  position: number;
}
/** A comparison operator. */
export type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
/** A comparison operator. */
export interface CompareToken {
  /** Discriminant for comparison tokens. */
  kind: "compare";
  /** The comparison operator. */
  op: CompareOp;
  /** Zero-based index where the operator starts. */
  position: number;
}
/** A short-circuit logical operator. */
export interface LogicToken {
  /** Discriminant for logical tokens. */
  kind: "logic";
  /** The logical operator. */
  op: "&&" | "||";
  /** Zero-based index where the operator starts. */
  position: number;
}
/** The logical negation prefix. */
export interface NotToken {
  /** Discriminant for negation tokens. */
  kind: "not";
  /** Zero-based index of the exclamation mark. */
  position: number;
}
/** The keyword that starts a conditional expression. */
export interface IfToken {
  /** Discriminant for if tokens. */
  kind: "if";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The keyword that introduces the branch a conditional takes when its condition is false. */
export interface ElseToken {
  /** Discriminant for else tokens. */
  kind: "else";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** The keyword that starts a while loop. */
export interface WhileToken {
  /** Discriminant for while tokens. */
  kind: "while";
  /** Zero-based index where the keyword starts. */
  position: number;
}
/** A lexical token. */
export type Token =
  | NumberToken
  | OpToken
  | CompoundAssignToken
  | ParenToken
  | BraceToken
  | IdentifierToken
  | LetToken
  | MutToken
  | EqualsToken
  | SemicolonToken
  | AmpersandToken
  | BoolToken
  | CompareToken
  | LogicToken
  | NotToken
  | IfToken
  | ElseToken | WhileToken;

/**
 * Splits Tuff source into tokens, skipping whitespace.
 * @param source The Tuff source to split.
 * @returns Ok with the tokens, or Err describing the first invalid character or overflowing literal.
 */
export function tokenize(source: string): Result<Token[], TuffError> {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    if (/\s/.test(source[i] ?? "")) {
      i++;
      continue;
    }
    const scanned = scanToken(source, i);
    if (!scanned.ok) return scanned;
    tokens.push(scanned.value.token);
    i = scanned.value.next;
  }
  return { ok: true, value: tokens };
}

/** One token read from the source, and the index just past it. */
interface Scan {
  /** The token that was read. */
  token: Token;
  /** Index of the first character after the token. */
  next: number;
}

/**
 * Reads the token that starts at a non-whitespace character.
 * @param source The Tuff source.
 * @param i Index of the first character of the token.
 * @returns Ok with the token and the index after it, or Err for an invalid character or overflowing literal.
 */
function scanToken(source: string, i: number): Result<Scan, TuffError> {
  const c = source[i] ?? "";
  if (/\d/.test(c)) return scanNumber(source, i);
  if (/[A-Za-z_]/.test(c)) return { ok: true, value: scanWord(source, i) };

  const pair = twoCharToken(source, i);
  if (pair !== undefined) return { ok: true, value: pair };

  const single = singleCharToken(c, i);
  if (single !== undefined) return { ok: true, value: { token: single, next: i + 1 } };

  if (c === "|") {
    return invalidSource(i, {
      message: 'Found a single "|", which Tuff does not use.',
      context: `the "|" at position ${i}`,
      why: 'Tuff writes logical or as "||", so a single "|" has no meaning.',
      fix: 'Write "||" for logical or, or remove the "|".',
    });
  }
  return invalidSource(i, {
    message: `Unexpected character "${c}".`,
    context: `the character "${c}" at position ${i}`,
    why: "Tuff source may contain only digits, letters, _, + - * /, =, ;, &, !, <, >, parentheses and braces.",
    fix: "Remove the character, or replace it with a permitted one.",
  });
}

/**
 * Reads a decimal integer literal.
 * @param source The Tuff source.
 * @param start Index of the first digit.
 * @returns Ok with the number token, or Err if the literal is outside the safe integer range.
 */
function scanNumber(source: string, start: number): Result<Scan, TuffError> {
  let i = start;
  while (i < source.length && /\d/.test(source[i] ?? "")) i++;
  const value = Number(source.slice(start, i));
  if (!Number.isSafeInteger(value)) return overflow(start, "The number literal");
  return { ok: true, value: { token: { kind: "number", value, position: start }, next: i } };
}

/**
 * Reads a name, or one of the keywords that share its spelling.
 * @param source The Tuff source.
 * @param start Index of the first letter or underscore.
 * @returns The keyword or identifier token and the index after it.
 */
function scanWord(source: string, start: number): Scan {
  let i = start;
  while (i < source.length && /[A-Za-z0-9_]/.test(source[i] ?? "")) i++;
  const name = source.slice(start, i);
  const token: Token = name === "let" ? { kind: "let", position: start }
    : name === "mut" ? { kind: "mut", position: start }
    : name === "if" ? { kind: "if", position: start }
    : name === "else" ? { kind: "else", position: start }
    : name === "while" ? { kind: "while", position: start }
    : name === "true" || name === "false" ? { kind: "bool", value: name === "true", position: start }
    : { kind: "identifier", name, position: start };
  return { token, next: i };
}

/**
 * Reads a two-character operator, if one starts at the index.
 * @param source The Tuff source.
 * @param i Index of the first character.
 * @returns The token and the index after it, or undefined if no two-character operator starts here.
 */
function twoCharToken(source: string, i: number): Scan | undefined {
  const pair = source.slice(i, i + 2);

  if (pair === "==" || pair === "!=" || pair === "<=" || pair === ">=") {
    return { token: { kind: "compare", op: pair, position: i }, next: i + 2 };
  }
  if (pair === "&&" || pair === "||") return { token: { kind: "logic", op: pair, position: i }, next: i + 2 };
  if (pair === "+=") return { token: { kind: "compoundAssign", op: "+", position: i }, next: i + 2 };
  return undefined;
}

/**
 * Builds the token for a single-character operator, bracket or punctuation mark.
 * @param c The character.
 * @param position Zero-based index of the character.
 * @returns The token, or undefined if the character is not a single-character token.
 */
function singleCharToken(c: string, position: number): Token | undefined {
  if (c === "+" || c === "-" || c === "*" || c === "/") return { kind: "op", op: c, position };
  if (c === "(" || c === ")") return { kind: "paren", paren: c, position };
  if (c === "{" || c === "}") return { kind: "brace", brace: c, position };
  if (c === "<" || c === ">") return { kind: "compare", op: c, position };
  if (c === "!") return { kind: "not", position };
  if (c === "=") return { kind: "equals", position };
  if (c === ";") return { kind: "semicolon", position };
  if (c === "&") return { kind: "ampersand", position };
  return undefined;
}
