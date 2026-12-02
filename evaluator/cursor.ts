import type { Token } from "../lexer/tokenize.ts";

/** A plain value: an integer or a boolean. */
export type Scalar = number | boolean;

/** A reference to another binding, created by `&name` or `&mut name`. */
export interface Reference {
  /** The binding the reference points at. Reading through it sees later assignments. */
  target: Binding;
  /** Whether the reference was created with `&mut` and may be assigned through with `*name = ...;`. */
  mutable: boolean;
}

/** What a binding holds: a scalar, or a reference to another binding. */
export type Value = Scalar | Reference;

/** A value bound by a let declaration. */
export interface Binding {
  /** The current value of the name. */
  value: Value;
  /** Whether the name may be assigned with `name = ...;`, which requires `let mut`. */
  mutable: boolean;
}

/** Bindings declared by one block, keyed by name. */
export type Scope = Map<string, Binding>;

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
 * Reports whether a held value is a reference rather than a scalar.
 * @param value The value to check.
 * @returns True if the value is a reference.
 */
export function isReference(value: Value): value is Reference {
  return typeof value === "object";
}

/**
 * Finds the binding for a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The binding, or undefined if no enclosing block declares the name.
 */
export function lookup(scopes: Scope[], name: string): Binding | undefined {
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
  if (token.kind === "let") return 'the keyword "let"';
  if (token.kind === "mut") return 'the keyword "mut"';
  if (token.kind === "equals") return 'the "="';
  if (token.kind === "semicolon") return 'the ";"';
  return "an operator, a number, or a bracket";
}
