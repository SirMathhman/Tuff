import { Err, Ok, type Result } from "../result.ts";
import { INTEGER_RANGES, isIntegerTypeName } from "../type-names.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, type DepthBudget } from "../depth.ts";
import type { Token } from "./tokens.ts";
import type {
  AstNode,
  BlockNode,
  DeclarationAnnotation,
  IfNode,
  ProgramNode,
  StatementNode,
  WhileNode,
} from "./ast.ts";
import { parseTypeName } from "./typename.ts";
import {
  createParserState,
  endOfInputError,
  errorAtCurrent,
  peek,
  spanFrom,
  tooDeepError,
  unexpectedTokenError,
  type ParseDispatch,
  type ParserState,
} from "./state.ts";
import { parseMatch } from "./match.ts";
import { parseCallArguments, parseFunction } from "./function.ts";
import { parseExpressionOrAssignment } from "./assignment.ts";
import { parseArrayLiteral } from "./arrays.ts";
import { parseTupleLiteralTail } from "./tuples.ts";
import { parseMemberTail, parseStructDecl, parseStructLiteral } from "./structs.ts";
import { parseComparison } from "./operators.ts";

/**
 * Parses a token stream into a program AST.
 * @param tokens - The tokens to parse.
 * @param budget - Depth budget for tracking recursion.
 * @returns The parsed program or a diagnostic error.
 */
export function parse(tokens: Token[], budget: DepthBudget): Result<ProgramNode, Diagnostic> {
  const dispatch: ParseDispatch = { expression: parseExpression, primary: parsePrimary };
  const state = createParserState(tokens, budget, dispatch);
  const sequence = parseSequence(state, false);
  if (!sequence.ok) return sequence;
  return Ok({ kind: "program", ...sequence.value, span: spanFrom(state, 0) });
}

/** The statements of a program or block. */
interface ParsedSequence {
  /** The statements in order. */
  body: StatementNode[];
  /** Whether the last statement is the sequence's result. */
  hasTail: boolean;
}

/**
 * Parses statements up to the end of input, or up to '}' inside a block.
 * A ';' separates statements and discards a value. It may be omitted after the
 * final statement, and after a block, if, while, struct or function that ends in '}'.
 * @param state - The parser state.
 * @param inBlock - Whether a '}' ends the sequence.
 * @returns The parsed statements or a diagnostic error.
 */
function parseSequence(state: ParserState, inBlock: boolean): Result<ParsedSequence, Diagnostic> {
  const body: StatementNode[] = [];
  const atEnd = () => !peek(state) || (inBlock && peek(state)!.kind === "rightBrace");
  let hasTail = false;

  while (!atEnd()) {
    const stmt = parseStatement(state);
    if (!stmt.ok) return stmt;
    body.push(stmt.value);
    const { kind } = stmt.value;
    const braced = state.tokens[state.pos - 1]?.kind === "rightBrace";

    if (peek(state)?.kind === "semicolon") {
      state.pos++;
      hasTail = false;
    } else if (atEnd()) {
      if (
        inBlock &&
        (kind === "variableDecl" || kind === "functionDecl" || kind === "structDecl")
      ) {
        return Err(
          errorAtCurrent(state, "Block ends with a declaration", "'let' needs ';'", "add ';'"),
        );
      }
      hasTail = true;
    } else if (
      braced &&
      (kind === "block" ||
        kind === "if" ||
        kind === "while" ||
        kind === "structDecl" ||
        kind === "functionDecl")
    ) {
      hasTail = false;
    } else {
      return Err(unexpectedTokenError(state));
    }
  }

  return Ok({ body, hasTail });
}

/**
 * Parses the tail of an if construct: an optional 'else' branch.
 * @param state - The parser state.
 * @returns The parsed alternate branch, or undefined if no 'else' is present.
 */
function parseIfTail(state: ParserState): Result<StatementNode | undefined, Diagnostic> {
  if (peek(state)?.kind !== "else") return Ok(undefined);
  state.pos++;
  return parseBranch(state);
}

/**
 * Parses an expression: additive [comparisonOp additive]. Comparisons do not chain.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseExpression(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  const result = parseComparison(state);
  depthExit(state.budget);
  return result;
}

/**
 * Parses a primary expression followed by any postfix member chains:
 * number | boolean | identifier | array literal | struct literal | if-else | match | "(" expression ")" | "{" block "}",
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
 * Parses 'max<T>()' or 'min<T>()' once the name is consumed, as the literal
 * limit of the width. Anything not spelled exactly so is left unconsumed.
 * @param state - The parser state.
 * @param name - The consumed identifier's name.
 * @param first - The index of the identifier token, for spans.
 * @returns The limit literal, or undefined.
 */
function parseWidthLimit(state: ParserState, name: string, first: number): AstNode | undefined {
  if (name !== "max" && name !== "min") return undefined;
  const [open, width, close, left, right] = state.tokens.slice(state.pos, state.pos + 5);
  if (open?.kind !== "operator" || open.operator !== "<") return undefined;
  if (width?.kind !== "identifier" || !isIntegerTypeName(width.name)) return undefined;
  if (close?.kind !== "operator" || close.operator !== ">") return undefined;
  if (left?.kind !== "leftParen" || right?.kind !== "rightParen") return undefined;
  state.pos += 5;
  const [min, max] = INTEGER_RANGES[width.name];
  const value = name === "max" ? max : min;
  return { kind: "literal", value, suffix: width.name, span: spanFrom(state, first) };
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
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  const first = state.pos;
  state.pos++;
  const expr = parseExpression(state);
  // A ',' after the first expression turns the parenthesized group into a
  // tuple literal; a group of one expression stays a parenthesized group.
  if (expr.ok && peek(state)?.kind === "comma") {
    const tuple = parseTupleLiteralTail(state, first, expr.value);
    depthExit(state.budget);
    return tuple;
  }
  depthExit(state.budget);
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

/**
 * Parses an if construct: if (condition) consequent [else alternate]
 * With an 'else' branch, neither branch may be a bare assignment or an if without 'else'.
 * @param state - The parser state.
 * @returns The parsed if node or a diagnostic error.
 */
function parseIf(state: ParserState): Result<IfNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  const first = state.pos;

  // Consume 'if' keyword
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected '(' after 'if'",
        "conditions are parenthesized",
        "write 'if (condition)'",
      ),
    );
  }
  state.pos++;

  // Parse condition
  const condition = parseExpression(state);
  if (!condition.ok) {
    depthExit(state.budget);
    return condition;
  }

  // Expect ')'
  const closeParen = peek(state);
  if (!closeParen || closeParen.kind !== "rightParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected ')' after if condition",
        "the condition's '(' is still open",
        "add ')'",
      ),
    );
  }
  state.pos++;

  // Parse consequent - can be any statement, expression, or block
  const consequent = parseBranch(state);
  if (!consequent.ok) {
    depthExit(state.budget);
    return consequent;
  }

  // 'else' is optional: without it, this is an if statement (no value)
  const tail = parseIfTail(state);
  if (!tail.ok) {
    depthExit(state.budget);
    return tail;
  }
  const alternate = tail.value;

  depthExit(state.budget);
  if (
    alternate !== undefined &&
    !(isExpressionNode(consequent.value) && isExpressionNode(alternate))
  ) {
    return Err(
      errorAtCurrent(
        state,
        "If-else branch is a statement",
        "branches of an if with 'else' must be expressions or blocks",
        "wrap the statement in '{ ...; }'",
      ),
    );
  }
  return Ok({
    kind: "if",
    condition: condition.value,
    consequent: consequent.value,
    alternate,
    span: spanFrom(state, first),
  });
}

/**
 * Parses a while loop statement: while (condition) body
 * The condition must be parenthesized; the body is any statement or block.
 * @param state - The parser state.
 * @returns The parsed while node or a diagnostic error.
 */
function parseWhile(state: ParserState): Result<WhileNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));

  // Consume 'while' keyword
  const first = state.pos;
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected '(' after 'while'",
        "conditions are parenthesized",
        "write 'while (condition)'",
      ),
    );
  }
  state.pos++;

  // Parse condition
  const condition = parseExpression(state);
  if (!condition.ok) {
    depthExit(state.budget);
    return condition;
  }

  // Expect ')'
  const closeParen = peek(state);
  if (!closeParen || closeParen.kind !== "rightParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected ')' after while condition",
        "the condition's '(' is still open",
        "add ')'",
      ),
    );
  }
  state.pos++;

  // Parse body - can be any statement or block
  const body = parseBranch(state);
  depthExit(state.budget);
  if (!body.ok) return body;

  return Ok({
    kind: "while",
    condition: condition.value,
    body: body.value,
    span: spanFrom(state, first),
  });
}

/**
 * Checks whether a parsed branch node is valid in an if-else branch.
 * @param node - The parsed branch node.
 * @returns True if the node can appear in an if-else branch.
 */
function isExpressionNode(node: StatementNode): boolean {
  switch (node.kind) {
    case "variableDecl":
    case "structDecl":
    case "assign":
    case "compoundAssign":
    case "derefAssign":
    case "indexAssign":
    case "fieldAssign":
    case "tupleAssign":
    case "break":
    case "continue":
      return false;
    default:
      return true;
  }
}

/**
 * Parses an if or while branch: any statement except a declaration, or a block.
 * @param state - The parser state.
 * @returns The parsed statement or a diagnostic error.
 */
function parseBranch(state: ParserState): Result<StatementNode, Diagnostic> {
  if (peek(state)?.kind === "let") {
    return Err(
      errorAtCurrent(
        state,
        "Declaration used as a branch body",
        "a 'let' outside braces would have no scope",
        "wrap the declaration in '{ ... }'",
      ),
    );
  }
  if (peek(state)?.kind === "fn") {
    return Err(
      errorAtCurrent(
        state,
        "Declaration used as a branch body",
        "an 'fn' outside braces would leak its signature into one branch only",
        "wrap the declaration in '{ ... }'",
      ),
    );
  }
  if (peek(state)?.kind === "struct") {
    return Err(
      errorAtCurrent(
        state,
        "Declaration used as a branch body",
        "a 'struct' outside braces would leak its fields into one branch only",
        "wrap the declaration in '{ ... }'",
      ),
    );
  }
  return parseStatement(state);
}

/**
 * Parses a block: '{' sequence '}'.
 * @param state - The parser state, positioned at '{'.
 * @returns The parsed block node or a diagnostic error.
 */
function parseBlock(state: ParserState): Result<BlockNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  const first = state.pos;
  state.pos++;
  const sequence = parseSequence(state, true);
  depthExit(state.budget);
  if (!sequence.ok) return sequence;

  if (peek(state)?.kind !== "rightBrace") {
    return Err(errorAtCurrent(state, "Expected closing brace", "a '{' is still open", "add '}'"));
  }
  state.pos++;

  return Ok({ kind: "block", ...sequence.value, span: spanFrom(state, first) });
}

/**
 * Parses a statement: declaration, assignment, if, while, break, continue,
 * block, or expression. In statement position '{' is always a block.
 * @param state - The parser state.
 * @returns The parsed statement node or a diagnostic error.
 */
function parseStatement(state: ParserState): Result<StatementNode, Diagnostic> {
  const token = peek(state);
  if (!token) {
    return Err(endOfInputError(state));
  }
  if (token.kind === "if") return parseIf(state);
  if (token.kind === "while") return parseWhile(state);
  if (token.kind === "break") {
    state.pos++;
    return Ok({ kind: "break", span: spanFrom(state, state.pos - 1) });
  }
  if (token.kind === "continue") {
    state.pos++;
    return Ok({ kind: "continue", span: spanFrom(state, state.pos - 1) });
  }
  if (token.kind === "leftBrace") return parseBlock(state);
  if (token.kind === "let") return parseDeclaration(state);
  if (token.kind === "fn") return parseFunction(state);
  if (token.kind === "struct") return parseStructDecl(state);
  return parseExpressionOrAssignment(state, parseExpression);
}

/**
 * Parses a variable declaration: let [mut] identifier [: typeName] = expression
 * @param state - The parser state.
 * @returns The parsed declaration node or a diagnostic error.
 */
function parseDeclaration(state: ParserState): Result<StatementNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume 'let'
  // Check if followed by 'mut' keyword
  let mutable = false;
  const maybeMut = peek(state);
  if (maybeMut && maybeMut.kind === "mut") {
    mutable = true;
    state.pos++;
  }
  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected identifier after 'let'",
        "a declaration needs a name that is not a keyword",
        "write 'let name = value'",
      ),
    );
  }
  state.pos++;

  // An optional ': typeName' annotation follows the name.
  let annotation: DeclarationAnnotation | undefined;
  if (peek(state)?.kind === "colon") {
    state.pos++;
    const parsed = parseTypeName(state, true);
    if (!parsed.ok) return parsed;
    annotation = parsed.value;
  }

  const assignToken = peek(state);
  if (!assignToken || assignToken.kind !== "assign") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '=' after variable name",
        "every variable needs an initial value",
        "add '= value'",
      ),
    );
  }
  state.pos++;

  const init = parseExpression(state);
  if (!init.ok) return init;

  const span = spanFrom(state, first);
  return Ok({
    kind: "variableDecl",
    name: nameToken.name,
    mutable,
    ...(annotation === undefined ? {} : { annotation }),
    init: init.value,
    span,
  });
}
