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
/** A lexical token. */
export type Token =
  | NumberToken
  | OpToken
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
  | ElseToken;

/**
 * Splits Tuff source into tokens, skipping whitespace.
 * @param source The Tuff source to split.
 * @returns Ok with the tokens, or Err describing the first invalid character or overflowing literal.
 */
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
      if (!Number.isSafeInteger(value)) return overflow(start, "The number literal");
      tokens.push({ kind: "number", value, position: start });
    } else if (/[A-Za-z_]/.test(c)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i] ?? "")) i++;
      const name = source.slice(start, i);
      if (name === "let") tokens.push({ kind: "let", position: start });
      else if (name === "mut") tokens.push({ kind: "mut", position: start });
      else if (name === "if") tokens.push({ kind: "if", position: start });
      else if (name === "else") tokens.push({ kind: "else", position: start });
      else if (name === "true" || name === "false") tokens.push({ kind: "bool", value: name === "true", position: start });
      else tokens.push({ kind: "identifier", name, position: start });
    } else if (c === "+" || c === "-" || c === "*" || c === "/") {
      tokens.push({ kind: "op", op: c, position: i });
      i++;
    } else if (c === "(" || c === ")") {
      tokens.push({ kind: "paren", paren: c, position: i });
      i++;
    } else if (c === "{" || c === "}") {
      tokens.push({ kind: "brace", brace: c, position: i });
      i++;
    } else if (["==", "!=", "<=", ">="].includes(source.slice(i, i + 2))) {
      tokens.push({ kind: "compare", op: source.slice(i, i + 2) as CompareOp, position: i });
      i += 2;
    } else if (c === "<" || c === ">") {
      tokens.push({ kind: "compare", op: c, position: i });
      i++;
    } else if (c === "!") {
      tokens.push({ kind: "not", position: i });
      i++;
    } else if (c === "=") {
      tokens.push({ kind: "equals", position: i });
      i++;
    } else if (c === ";") {
      tokens.push({ kind: "semicolon", position: i });
      i++;
    } else if (c === "&" && source[i + 1] === "&") {
      tokens.push({ kind: "logic", op: "&&", position: i });
      i += 2;
    } else if (c === "&") {
      tokens.push({ kind: "ampersand", position: i });
      i++;
    } else if (c === "|" && source[i + 1] === "|") {
      tokens.push({ kind: "logic", op: "||", position: i });
      i += 2;
    } else if (c === "|") {
      return invalidSource(i, 'Expected "||", but found a single "|".', 'Write "||" for logical or, or remove the "|".');
    } else {
      return invalidSource(
        i,
        `Unexpected character "${c}". Only digits, letters, _, + - * /, =, ;, &, !, <, >, parentheses and braces are allowed.`,
        "Remove the character, or replace it with a permitted one.",
      );
    }
  }
  return { ok: true, value: tokens };
}
