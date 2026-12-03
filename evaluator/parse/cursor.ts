import type { Token } from "../../lexer/tokens.ts";
import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { Expr } from "../ast/ast.ts";

/** Read position over the token list. */
export interface Cursor {
  /** The tokens being parsed. */
  tokens: Token[];
  /** Index of the next unread token. */
  index: number;
  /** Length of the original source, used to position end-of-input errors. */
  sourceLength: number;
  /** Current nesting depth of groups, blocks and conditionals. */
  depth: number;
}

/** Deepest allowed nesting of groups and conditionals. Deeper input returns an error instead of exhausting the stack. */
export const MAX_NESTING = 1000;

/** Parses one expression. Passed in so block and statement do not import the expression parser. */
export type ParseExpression = (cursor: Cursor) => Result<Expr, TuffError>;

/**
 * Reports whether a token is the given closing character.
 * @param token The token to check, if any.
 * @param closer The closing character the group requires.
 * @returns True if the token is that closing character.
 */
export function isCloser(token: Token | undefined, closer: ")" | "}"): boolean {
  if (token?.kind === "paren") return token.paren === closer;
  return token?.kind === "brace" && token.brace === closer;
}

/**
 * Describes the token found where a declared name was expected.
 * @param token The token found, or undefined at the end of the source.
 * @returns A phrase naming the token for an error message.
 */
export function describeFound(token: Token | undefined): string {
  if (token === undefined) return "the end of the source";

  switch (token.kind) {
    case "number":
      return "a number";
    case "op":
    case "compare":
    case "logic":
      return `the operator "${token.op}"`;
    case "paren":
    case "brace":
      return "a bracket";
    case "identifier":
      return `the name "${token.name}"`;
    case "let":
      return 'the keyword "let"';
    case "mut":
      return 'the keyword "mut"';
    case "if":
      return 'the keyword "if"';
    case "else":
      return 'the keyword "else"';
    case "while":
      return 'the keyword "while"';
    case "match":
      return 'the keyword "match"';
    case "case":
      return 'the keyword "case"';
    case "arrow":
      return 'the "=>"';
    case "bool":
      return `the keyword "${token.value}"`;
    case "equals":
      return 'the "="';
    case "compoundAssign":
      return 'the "+="';
    case "semicolon":
      return 'the ";"';
    case "colon":
      return 'the ":"';
    case "bracket":
      return `the "${token.bracket}"`;
    case "comma": return 'the ","';
    case "ampersand":
      return 'the "&"';
    case "not":
      return 'the "!"';
  }
}
