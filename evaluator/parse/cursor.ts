import { type Result } from "../../core/result";
import { type TuffError } from "../../core/tuff-error";
import type { Token } from "../../lexer/tokenize";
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
    case "bool":
      return `the keyword "${token.value}"`;
    case "equals":
      return 'the "="';
    case "semicolon":
      return 'the ";"';
    case "ampersand":
      return 'the "&"';
    case "not":
      return 'the "!"';
  }
}

/**
 * Finds the brace that closes the brace opened at an index.
 * @param tokens The tokens being parsed.
 * @param open Index of the opening brace.
 * @returns The index of the matching closing brace, or undefined if the source never closes it.
 */
export function closingBraceOf(tokens: Token[], open: number): number | undefined {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== "brace") continue;

    if (token.brace === "{") depth++;
    else {
      depth--;
      if (depth === 0) return i;
    }
  }
  return undefined;
}

/**
 * Reports whether a block ends with a statement: a semicolon comes right before its closing brace,
 * or the block ends with a nested block that does.
 * @param tokens The tokens being parsed.
 * @param close Index of the block's closing brace.
 * @returns True if the block ends as a statement.
 */
export function endsAsStatement(tokens: Token[], close: number): boolean {
  const before = tokens[close - 1];
  if (before?.kind === "semicolon") return true;
  if (before?.kind === "brace" && before.brace === "}") return endsAsStatement(tokens, close - 1);
  return false;
}

/**
 * Reports whether the brace at the cursor opens a block statement rather than a block expression.
 * @param cursor The read position, at the opening brace.
 * @returns True if the block ends as a statement.
 */
export function startsBlockStatement(cursor: Cursor): boolean {
  const close = closingBraceOf(cursor.tokens, cursor.index);
  return close !== undefined && endsAsStatement(cursor.tokens, close);
}

/** How an `if` at statement position is parsed: as a statement, as an expression, or as an error when its branches differ. */
export type IfShape = "statement" | "mixed" | "expression";

/**
 * Reports whether a token is a brace of the given kind.
 * @param token The token to check, if any.
 * @param brace The brace character.
 * @returns True if the token is that brace.
 */
function isBrace(token: Token | undefined, brace: "{" | "}"): boolean {
  return token?.kind === "brace" && token.brace === brace;
}

/**
 * Finds the index of the parenthesis that closes the one opened at an index.
 * @param tokens The tokens being parsed.
 * @param open Index of the opening parenthesis.
 * @returns The index of the matching closing parenthesis, or undefined if the source never closes it.
 */
function closingParenOf(tokens: Token[], open: number): number | undefined {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== "paren") continue;

    if (token.paren === "(") depth++;
    else {
      depth--;
      if (depth === 0) return i;
    }
  }
  return undefined;
}

/**
 * Finds the `else` that pairs with an `if` whose first branch starts at an index, skipping nested groups and ifs.
 * @param tokens The tokens being parsed.
 * @param start Index of the first token of the first branch.
 * @returns The index of the else, or undefined if a semicolon or an unmatched closer comes first.
 */
function elseAfter(tokens: Token[], start: number): number | undefined {
  let depth = 0;
  let pendingIfs = 0;

  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) return undefined;

    if (token.kind === "paren" || token.kind === "brace") {
      const opens = token.kind === "paren" ? token.paren === "(" : token.brace === "{";
      depth += opens ? 1 : -1;
      if (depth < 0) return undefined;
      continue;
    }
    if (depth > 0) continue;
    if (token.kind === "semicolon") return undefined;
    if (token.kind === "if") pendingIfs++;

    if (token.kind === "else") {
      if (pendingIfs === 0) return i;
      pendingIfs--;
    }
  }
  return undefined;
}

/**
 * Reports whether the brace at an index opens a block that ends as a statement.
 * @param tokens The tokens being parsed.
 * @param index Index of the token that may open the block.
 * @returns True if the token opens a block statement.
 */
function opensBlockStatement(tokens: Token[], index: number): boolean {
  if (!isBrace(tokens[index], "{")) return false;
  const close = closingBraceOf(tokens, index);
  return close !== undefined && endsAsStatement(tokens, close);
}

/**
 * Classifies an `if` at statement position by its branches: both statement blocks, both expressions, or mixed.
 * @param tokens The tokens being parsed.
 * @param index Index of the `if` keyword.
 * @returns The shape. An `if` that is malformed is an expression, so the expression parser reports the error.
 */
export function ifShape(tokens: Token[], index: number): IfShape {
  const open = tokens[index + 1];
  if (open?.kind !== "paren" || open.paren !== "(") return "expression";
  const close = closingParenOf(tokens, index + 1);
  if (close === undefined) return "expression";

  const thenStart = close + 1;
  let thenStatement = false;
  let elseAt: number | undefined;

  if (isBrace(tokens[thenStart], "{")) {
    const thenClose = closingBraceOf(tokens, thenStart);
    if (thenClose === undefined) return "expression";
    thenStatement = endsAsStatement(tokens, thenClose);
    elseAt = tokens[thenClose + 1]?.kind === "else" ? thenClose + 1 : undefined;
  } else {
    elseAt = elseAfter(tokens, thenStart);
  }
  if (elseAt === undefined) return "expression";

  const elseStatement = opensBlockStatement(tokens, elseAt + 1);
  if (thenStatement !== elseStatement) return "mixed";
  return thenStatement ? "statement" : "expression";
}



