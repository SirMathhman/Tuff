import assert from "node:assert/strict";
import type { Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import type { OperatorToken, Token } from "./tokens.ts";
import type { AstNode } from "./ast.ts";

/** The recursive parse entry points owned by the core parser. */
export interface ParseDispatch {
  /** Parses an expression. */
  expression: (state: ParserState) => Result<AstNode, Diagnostic>;
  /** Parses a primary expression, the operand an operator applies to. */
  primary: (state: ParserState) => Result<AstNode, Diagnostic>;
}

/** Internal parser state. */
export interface ParserState {
  /** The current token position. */
  pos: number;
  /** The tokens to parse. */
  tokens: Token[];
  /** Recursive entry points provided by the core parser. */
  dispatch: ParseDispatch;
  /** Every struct name declared anywhere in the program, so annotations can accept them. */
  structNames: Set<string>;
  /** Every type alias name declared anywhere in the program, so annotations
   * accept them wherever they accept struct names. */
  typeAliasNames: Set<string>;
  /** The type parameters of the function being parsed, innermost last: an
   * annotation inside a generic function names its parameters here. */
  typeParams: string[];
  /** Whether the type being parsed follows 'is', the one place 'Int' may stand. */
  testingType: boolean;
  /** The lifetime names of the enclosing 'lifetimes' blocks, innermost last. */
  lifetimes: string[];
}

/**
 * Collects every name following a 'struct' keyword, so type annotations may
 * name a struct regardless of where its declaration sits in the source.
 * @param tokens - The full token stream of the program.
 * @returns The set of declared struct names.
 */
function collectStructNames(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i + 1 < tokens.length; i++) {
    const next = tokens[i + 1]!;
    if (tokens[i]!.kind === "struct" && next.kind === "identifier") {
      names.add(next.name);
    }
  }
  return names;
}

/**
 * Collects every name following a 'type' keyword, so annotations may name an
 * alias regardless of where its declaration sits in the source.
 * @param tokens - The full token stream of the program.
 * @returns The set of declared type alias names.
 */
function collectTypeAliasNames(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i + 1 < tokens.length; i++) {
    const next = tokens[i + 1]!;
    if (tokens[i]!.kind === "type" && next.kind === "identifier") {
      names.add(next.name);
    }
  }
  return names;
}

/**
 * Creates a new parser state.
 * @param tokens - The tokens to parse.
 * @param dispatch - The recursive parse entry points.
 * @returns A fresh parser state.
 */
export function createParserState(tokens: Token[], dispatch: ParseDispatch): ParserState {
  return {
    pos: 0,
    tokens,
    dispatch,
    structNames: collectStructNames(tokens),
    typeAliasNames: collectTypeAliasNames(tokens),
    typeParams: [],
    testingType: false,
    lifetimes: [],
  };
}

/**
 * Peeks at the current token without consuming it.
 * @param state - The parser state.
 * @returns The current token or undefined if at end.
 */
export function peek(state: ParserState): Token | undefined {
  return state.tokens[state.pos];
}

/**
 * Peeks at the current operator token if present.
 * @param state - The parser state.
 * @returns The operator token or undefined.
 */
export function peekOperator(state: ParserState): OperatorToken | undefined {
  const token = peek(state);
  return token?.kind === "operator" ? token.operator : undefined;
}

/**
 * Checks if the current token is one of the specified operators.
 * @param state - The parser state.
 * @param operators - The operators to check for.
 * @returns True if the current token matches one of the operators.
 */
export function isOperator(state: ParserState, ...operators: OperatorToken[]): boolean {
  const op = peekOperator(state);
  return op !== undefined && operators.includes(op);
}

/**
 * Consumes the current operator token and advances the position.
 * Callers must ensure the current token is an operator before calling this function.
 * @param state - The parser state.
 * @returns The consumed operator.
 */
export function consumeOperator(state: ParserState): OperatorToken {
  const token = state.tokens[state.pos++]!;
  // This function is only called after isOperator() confirms the token is an operator.
  assert(token.kind === "operator", "Internal fault: consumeOperator reached a non-operator token");
  return token.operator;
}

/**
 * Computes the span from a starting token to the last consumed token.
 * @param state - The parser state.
 * @param first - Index of the first token of the construct.
 * @returns The source span.
 */
export function spanFrom(state: ParserState, first: number): SourceSpan {
  const start = state.tokens[first]?.start ?? 0;
  return { start, end: state.tokens[state.pos - 1]?.end ?? start };
}

/**
 * Finds the source range of the current token, or the end of input.
 * @param state - The parser state.
 * @returns The span.
 */
export function currentSpan(state: ParserState): SourceSpan {
  const token = peek(state);
  if (token) return { start: token.start, end: token.end };
  const end = state.tokens.at(-1)?.end ?? 0;
  return { start: end, end };
}

/**
 * Creates a diagnostic error at the current position.
 * @param state - The parser state.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to fix it.
 * @returns A diagnostic error.
 */
export function errorAtCurrent(
  state: ParserState,
  what: string,
  why: string,
  fix: string,
): Diagnostic {
  return diagnostic(what, why, fix, currentSpan(state));
}

/** The spelling of each token kind whose text is fixed by the language. */
type FixedTokenKind = Exclude<
  Token["kind"],
  "number" | "operator" | "compoundAssign" | "boolean" | "char" | "string" | "identifier"
>;

/** The source spelling of each fixed-text token kind, keyed so the compiler checks coverage. */
const FIXED_TOKEN_TEXT: Record<FixedTokenKind, string> = {
  leftParen: "(",
  rightParen: ")",
  leftBrace: "{",
  rightBrace: "}",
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
  arrow: "=>",
  wildcard: "_",
  assign: "=",
  semicolon: ";",
  ampersand: "&",
  colon: ":",
  comma: ",",
  fn: "fn",
  leftBracket: "[",
  rightBracket: "]",
  struct: "struct",
  type: "type",
  dot: ".",
};

/**
 * Names a token the way the source spells it, so a diagnostic can say which
 * token was found rather than only its kind.
 * @param token - The token to describe.
 * @returns A short description such as "identifier 'get'" or "'('".
 */
export function describeToken(token: Token): string {
  switch (token.kind) {
    case "identifier":
      return `identifier '${token.name}'`;
    case "number":
      return `number ${token.value}`;
    case "operator":
      return `operator '${token.operator}'`;
    case "compoundAssign":
      return `'${token.operator}='`;
    case "boolean":
      return `boolean ${token.value}`;
    case "char":
      return "character literal";
    case "string":
      return "string literal";
    default:
      return `'${FIXED_TOKEN_TEXT[token.kind]}'`;
  }
}

/**
 * Creates a diagnostic error for an unexpected token, naming the token found.
 * @param state - The parser state.
 * @returns A diagnostic error.
 */
export function unexpectedTokenError(state: ParserState): Diagnostic {
  const token = peek(state);
  return errorAtCurrent(
    state,
    "Unexpected token",
    token === undefined
      ? "the input ended where a token was expected"
      : `${describeToken(token)} cannot appear here`,
    "separate statements with ';' (only a block, if, while, for, or declaration ending in '}' may omit it)",
  );
}

/**
 * Creates a diagnostic error for source that stops mid-construct.
 * @param state - The parser state.
 * @returns A diagnostic error.
 */
export function endOfInputError(state: ParserState): Diagnostic {
  return errorAtCurrent(
    state,
    "Unexpected end of input",
    "the last construct is incomplete",
    "finish the expression or statement",
  );
}
