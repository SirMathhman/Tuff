import type { Token } from "../lexer/tokenize.ts";

/** Values bound by let declarations in one block, keyed by name. */
export type Scope = Map<string, number>;

/** Read position over the token list. */
export interface Cursor {
  /** The tokens being parsed. */
  tokens: Token[];
  /** Index of the next unread token. */
  index: number;
  /** Length of the original source, used to position end-of-input errors. */
  sourceLength: number;
  /** Current group nesting depth. */
  depth: number;
  /** Blocks currently being parsed, outermost first. */
  scopes: Scope[];
}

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
 * Finds the value bound to a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The bound value, or undefined if no enclosing block declares the name.
 */
export function lookup(scopes: Scope[], name: string): number | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const value = scopes[i]?.get(name);
    if (value !== undefined) return value;
  }
  return undefined;
}
