import { type Result } from "../../core/result";
import { type TuffError } from "../../core/tuff-error";
import type { Token } from "../../lexer/tokens.ts";
import type { Expr } from "../ast/ast.ts";

/** The type of a scalar: a number or a boolean. */
export type ValueType = "number" | "boolean";

/** A name bound to a scalar of a fixed type. */
export interface ScalarBinding {
  /** Discriminant for scalar names. */
  kind: "scalar";
  /** Whether the name may be assigned, which requires let mut. */
  mutable: boolean;
  /** The type fixed by the declaration. */
  type: ValueType;
}

/** A name bound to a reference to another name. */
export interface ReferenceBinding {
  /** Discriminant for reference names. */
  kind: "reference";
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Whether the reference was created with &mut. */
  refMutable: boolean;
  /** The name the reference points at. */
  target: StaticBinding;
}

/** A name as the parser sees it: a scalar of a fixed type, or a reference to another name. */
export type StaticBinding = ScalarBinding | ReferenceBinding;

/** Names declared by one block, keyed by name. */
export type StaticScope = Map<string, StaticBinding>;

/** A parsed expression with its checked type. */
export interface Typed {
  /** The expression. */
  expr: Expr;
  /** The type the expression produces. */
  type: ValueType;
}

/** Read position over the token list, with the names declared so far. */
export interface Cursor {
  /** The tokens being parsed. */
  tokens: Token[];
  /** Index of the next unread token. */
  index: number;
  /** Length of the original source, used to position end-of-input errors. */
  sourceLength: number;
  /** Current nesting depth of groups and conditionals. */
  depth: number;
  /** Blocks currently being parsed, outermost first. */
  scopes: StaticScope[];
}

/** Deepest allowed nesting of groups and conditionals. Deeper input returns an error instead of exhausting the stack. */
export const MAX_NESTING = 1000;

/** Parses one expression. Passed in so block and statement do not import the expression parser. */
export type ParseExpression = (cursor: Cursor) => Result<Typed, TuffError>;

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
 * Finds the static binding for a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The binding, or undefined if no enclosing block declares the name.
 */
export function lookupStatic(scopes: StaticScope[], name: string): StaticBinding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const binding = scopes[i]?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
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
    case "ampersand":
      return 'the "&"';
    case "not":
      return 'the "!"';
  }
}
