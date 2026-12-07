import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { createDepthBudget, depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type { OperatorToken, OperatorNode, Token } from "./lexer.ts";
import type { AstNode } from "./ast.ts";

/** Internal parser state. */
interface ParserState {
  /** The current token position. */
  pos: number;
  /** The tokens to parse. */
  tokens: Token[];
  /** The depth budget for tracking recursion. */
  budget: DepthBudget;
}

/**
 * Creates a new parser state.
 * @param tokens - The tokens to parse.
 * @param budget - Optional depth budget (creates one if not provided).
 * @returns A fresh parser state.
 */
function createParserState(tokens: Token[], budget?: DepthBudget): ParserState {
  return { pos: 0, tokens, budget: budget ?? createDepthBudget() };
}

/**
 * Parses a token stream into an AST.
 * @param tokens - The tokens to parse.
 * @param budget - Optional depth budget for tracking recursion.
 * @returns The parsed AST or a diagnostic error.
 */
export function parse(tokens: Token[], budget?: DepthBudget): Result<AstNode, Diagnostic> {
  const state = createParserState(tokens, budget);
  const result = parseExpression(state);
  if (!result.ok) return result;
  if (state.pos < state.tokens.length) {
    return Err(unexpectedTokenError(state));
  }
  return result;
}

/**
 * Parses an expression: term (("+" | "-") term)*
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseExpression(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());
  let left = parseTerm(state);
  if (!left.ok) {
    depthExit(state.budget);
    return left;
  }
  while (isOperator(state, "+", "-")) {
    const op = consumeOperator(state);
    const right = parseTerm(state);
    if (!right.ok) {
      depthExit(state.budget);
      return right;
    }
    left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
  }
  depthExit(state.budget);
  return left;
}

/**
 * Parses a term: unary (("*" | "/" | "%") unary)*
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseTerm(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());
  let left = parseUnary(state);
  if (!left.ok) {
    depthExit(state.budget);
    return left;
  }
  while (isOperator(state, "*", "/", "%")) {
    const op = consumeOperator(state);
    const right = parseUnary(state);
    if (!right.ok) {
      depthExit(state.budget);
      return right;
    }
    left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
  }
  depthExit(state.budget);
  return left;
}

/**
 * Parses a unary expression: "-" unary | primary
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnary(state: ParserState): Result<AstNode, Diagnostic> {
  if (peekOperator(state) !== "-") {
    return parsePrimary(state);
  }
  if (!depthEnter(state.budget)) return Err(tooDeepError());
  state.pos++;
  const operand = parseUnary(state);
  depthExit(state.budget);
  if (!operand.ok) return operand;
  return Ok({ kind: "unary", operator: "-", operand: operand.value });
}

/**
 * Parses a primary expression: number | "(" expression ")" | "{" expression "}"
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parsePrimary(state: ParserState): Result<AstNode, Diagnostic> {
  const token = peek(state);
  if (!token) {
    return Err({ message: `Unexpected end of input at position ${sourceEnd(state)}` });
  }
  if (token.kind === "number") {
    state.pos++;
    return Ok({ kind: "literal", value: token.value });
  }
  if (token.kind === "leftParen" || token.kind === "leftBrace") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const expr = parseExpression(state);
    depthExit(state.budget);
    if (!expr.ok) return expr;
    const closing = peek(state);
    const expectedKind = token.kind === "leftParen" ? "rightParen" : "rightBrace";
    if (!closing || closing.kind !== expectedKind) {
      const closerName = token.kind === "leftParen" ? "parenthesis" : "brace";
      return Err({ message: `Expected closing ${closerName} at position ${sourceEnd(state)}` });
    }
    state.pos++;
    return expr;
  }
  return Err(unexpectedTokenError(state));
}

/**
 * Peeks at the current token without consuming it.
 * @param state - The parser state.
 * @returns The current token or undefined if at end.
 */
function peek(state: ParserState): Token | undefined {
  return state.tokens[state.pos];
}

/**
 * Peeks at the current operator token if present.
 * @param state - The parser state.
 * @returns The operator token or undefined.
 */
function peekOperator(state: ParserState): OperatorToken | undefined {
  const token = peek(state);
  return token?.kind === "operator" ? token.operator : undefined;
}

/**
 * Checks if the current token is one of the specified operators.
 * @param state - The parser state.
 * @param operators - The operators to check for.
 * @returns True if the current token matches one of the operators.
 */
function isOperator(state: ParserState, ...operators: OperatorToken[]): boolean {
  const op = peekOperator(state);
  return op !== undefined && operators.includes(op);
}

/**
 * Consumes the current operator token and advances the position.
 * Callers must ensure the current token is an operator before calling this function.
 * @param state - The parser state.
 * @returns The consumed operator.
 */
function consumeOperator(state: ParserState): OperatorToken {
  const token = state.tokens[state.pos++]!;
  // This function is only called after isOperator() confirms the token is an operator.
  // The type system guarantees token.kind === "operator" at this point.
  return (token as OperatorNode).operator;
}

/**
 * Creates a diagnostic error for an unexpected token.
 * @param state - The parser state.
 * @returns A diagnostic error.
 */
function unexpectedTokenError(state: ParserState): Diagnostic {
  const token = peek(state);
  const position = token ? token.start : sourceEnd(state);
  return { message: `Unexpected token at position ${position}` };
}

/**
 * Creates a diagnostic error for exceeding the depth limit.
 * @returns A diagnostic error.
 */
function tooDeepError(): Diagnostic {
  return { message: `Expression nesting too deep (max ${MAX_DEPTH})` };
}

/**
 * Returns the end position of the last token in the stream.
 * @param state - The parser state.
 * @returns The end position of the last token, or 0 if empty.
 */
function sourceEnd(state: ParserState): number {
  const last = state.tokens[state.tokens.length - 1];
  return last ? last.end : 0;
}
