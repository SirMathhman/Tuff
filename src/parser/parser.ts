import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { Token } from "./tokens.ts";
import type { AstNode, ProgramNode } from "./ast.ts";
import { parseWidthLimit } from "./typename.ts";
import {
  createParserState,
  endOfInputError,
  errorAtCurrent,
  peek,
  spanFrom,
  unexpectedTokenError,
  type ParseDispatch,
  type ParserState,
} from "./state.ts";
import { parseMatch } from "./match.ts";
import { parseCallArguments, parseLambda, scanTypeArgs, startsLambda } from "./function.ts";
import { parseArrayLiteral } from "./arrays.ts";
import { parseTupleLiteralTail } from "./tuples.ts";
import { parseMemberTail, parseStructLiteral } from "./structs.ts";
import { parseLogicalOr } from "./operators.ts";
import { parseBlock, parseIf, parseSequence } from "./statements.ts";

/**
 * Parses a token stream into a program AST.
 * @param tokens - The tokens to parse.
 * @returns The parsed program or a diagnostic error.
 */
export function parse(tokens: Token[]): Result<ProgramNode, Diagnostic> {
  const dispatch: ParseDispatch = { expression: parseExpression, primary: parsePrimary };
  const state = createParserState(tokens, dispatch);
  const sequence = parseSequence(state, false);
  if (!sequence.ok) return sequence;
  return Ok({ kind: "program", ...sequence.value, span: spanFrom(state, 0) });
}

/**
 * Parses an expression from the looseest level down: logical-or, then logical
 * and, then comparison, arithmetic, and unary. Comparisons do not chain.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseExpression(state: ParserState): Result<AstNode, Diagnostic> {
  return parseLogicalOr(state);
}

/**
 * Parses a primary expression followed by any postfix member chains:
 * number | boolean | identifier | array literal | struct literal | if-else | match | "(" expression ")" | anonymous function | "{" block "}",
 * then zero or more '[' index ']' and '.' field suffixes binding tightest.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
export function parsePrimary(state: ParserState): Result<AstNode, Diagnostic> {
  const base = parsePrimaryCore(state);
  if (!base.ok) return base;
  return parseMemberTail(state, base.value);
}

/**
 * Parses the primary expression an identifier begins once the identifier
 * itself has been consumed: a struct literal, a call, or a variable reference.
 * @param state - The parser state.
 * @param name - The consumed identifier's name.
 * @param first - The index of the identifier token, for spans.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseIdentifierPrimary(
  state: ParserState,
  name: string,
  first: number,
): Result<AstNode, Diagnostic> {
  const limit = parseWidthLimit(state, name, first);
  if (limit !== undefined) return Ok(limit);
  // A '{' after an identifier opens a struct literal, not a block.
  if (peek(state)?.kind === "leftBrace") {
    return parseStructLiteral(state, name, first);
  }
  // 'Pair<I32> { ... }' opens a generic struct literal. The lookahead consumes
  // nothing unless the whole shape matches, and that shape is a parse error
  // today (a chained comparison), so no valid program changes meaning.
  const braceArgs = scanTypeArgs(state, "leftBrace");
  if (braceArgs !== undefined) {
    return parseStructLiteral(state, name, first, braceArgs);
  }
  // 'name<Ident, ...>(' opens a generic call. The lookahead consumes nothing
  // unless the whole shape matches, and that shape is a parse error today (a
  // chained comparison), so no valid program changes meaning.
  const typeArgs = scanTypeArgs(state);
  if (typeArgs !== undefined) {
    const args = parseCallArguments(state);
    if (!args.ok) return args;
    return Ok({
      kind: "call",
      callee: name,
      typeArgs,
      args: args.value,
      span: spanFrom(state, first),
    });
  }
  if (peek(state)?.kind !== "leftParen") {
    return Ok({ kind: "variableRef", name, span: spanFrom(state, state.pos - 1) });
  }
  const args = parseCallArguments(state);
  if (!args.ok) return args;
  return Ok({ kind: "call", callee: name, args: args.value, span: spanFrom(state, first) });
}

/**
 * Parses a primary expression without postfix indexes.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parsePrimaryCore(state: ParserState): Result<AstNode, Diagnostic> {
  const token = peek(state);
  if (!token) {
    return Err(endOfInputError(state));
  }
  if (token.kind === "number") {
    const first = state.pos;
    state.pos++;
    const literal: AstNode = {
      kind: "literal",
      value: token.value,
      ...(token.suffix === undefined ? {} : { suffix: token.suffix }),
      ...(token.isFloat === true ? { isFloat: true } : {}),
      span: spanFrom(state, first),
    };
    return Ok(literal);
  }
  if (token.kind === "boolean") {
    state.pos++;
    return Ok({ kind: "booleanLiteral", value: token.value, span: spanFrom(state, state.pos - 1) });
  }
  if (token.kind === "char") {
    state.pos++;
    return Ok({ kind: "charLiteral", value: token.value, span: spanFrom(state, state.pos - 1) });
  }
  if (token.kind === "string") {
    state.pos++;
    return Ok({ kind: "stringLiteral", value: token.value, span: spanFrom(state, state.pos - 1) });
  }
  if (token.kind === "identifier") {
    const first = state.pos;
    state.pos++;
    return parseIdentifierPrimary(state, token.name, first);
  }
  if (token.kind === "leftBracket") return parseArrayLiteral(state);
  if (token.kind === "if") return parseIfValue(state);
  // A '(' opening a parameter list followed by '=>' begins an anonymous
  // function; the shape test consumes nothing unless the whole shape matches.
  if (token.kind === "leftParen" && startsLambda(state)) return parseLambda(state);
  if (token.kind === "leftParen") return parseParenGroup(state);
  if (token.kind === "match") return parseMatch(state);
  if (token.kind === "leftBrace") return parseBlock(state);
  return Err(unexpectedTokenError(state));
}

/**
 * Parses a parenthesized group, or a tuple literal when a ',' follows the
 * first expression inside the parentheses.
 * @param state - The parser state.
 * @returns The parsed group's expression or tuple node, or a diagnostic error.
 */
function parseParenGroup(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  state.pos++;
  const expr = parseExpression(state);
  // A ',' after the first expression turns the parenthesized group into a
  // tuple literal; a group of one expression stays a parenthesized group.
  if (expr.ok && peek(state)?.kind === "comma") {
    const tuple = parseTupleLiteralTail(state, first, expr.value);
    return tuple;
  }
  if (!expr.ok) return expr;
  const closing = peek(state);
  if (!closing || closing.kind !== "rightParen") {
    return Err(
      errorAtCurrent(state, "Expected closing parenthesis", "a '(' is still open", "add ')'"),
    );
  }
  state.pos++;
  return expr;
}

/**
 * Parses an if expression used in value position, which requires an 'else'
 * branch to produce a value.
 * @param state - The parser state.
 * @returns The parsed if node or a diagnostic error.
 */
function parseIfValue(state: ParserState): Result<AstNode, Diagnostic> {
  const result = parseIf(state);
  if (!result.ok) return result;
  if (result.value.alternate === undefined) {
    return Err(
      errorAtCurrent(
        state,
        "Expected 'else' after if consequent",
        "an if without 'else' has no value, but a value is needed here",
        "add an 'else' branch",
      ),
    );
  }
  return result;
}
