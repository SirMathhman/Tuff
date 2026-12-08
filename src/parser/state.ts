import assert from "node:assert/strict";
import type { Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import { MAX_DEPTH, type DepthBudget } from "../depth.ts";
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
  /** The depth budget for tracking recursion. */
  budget: DepthBudget;
  /** Recursive entry points provided by the core parser. */
  dispatch: ParseDispatch;
  /** Every struct name declared anywhere in the program, so annotations can accept them. */
  structNames: Set<string>;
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
 * Creates a new parser state.
 * @param tokens - The tokens to parse.
 * @param budget - Depth budget for tracking recursion.
 * @param dispatch - The recursive parse entry points.
 * @returns A fresh parser state.
 */
export function createParserState(
  tokens: Token[],
  budget: DepthBudget,
  dispatch: ParseDispatch,
): ParserState {
  return { pos: 0, tokens, budget, dispatch, structNames: collectStructNames(tokens) };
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

/**
 * Creates a diagnostic error for an unexpected token.
 * @param state - The parser state.
 * @returns A diagnostic error.
 */
export function unexpectedTokenError(state: ParserState): Diagnostic {
  return errorAtCurrent(
    state,
    "Unexpected token",
    `a '${peek(state)?.kind ?? "end of input"}' token cannot appear here`,
    "check for a missing ';' or operator before it",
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

/**
 * Creates a diagnostic error for exceeding the depth limit.
 * @param state - The parser state.
 * @returns A diagnostic error.
 */
export function tooDeepError(state: ParserState): Diagnostic {
  return errorAtCurrent(
    state,
    `Expression nesting too deep (max ${MAX_DEPTH})`,
    "deeper trees could overflow the interpreter's stack",
    "split the expression using 'let' bindings",
  );
}
