import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, type DepthBudget } from "../depth.ts";
import { BASE_TYPE_NAMES, type BaseTypeName } from "../type-names.ts";
import type { OperatorToken, Token } from "./lexer.ts";
import type {
  AstNode,
  BlockNode,
  IfNode,
  ProgramNode,
  StatementNode,
  TypePointerLevel,
  WhileNode,
} from "./ast.ts";
import {
  consumeOperator,
  createParserState,
  endOfInputError,
  errorAtCurrent,
  isOperator,
  peek,
  peekOperator,
  spanFrom,
  tooDeepError,
  unexpectedTokenError,
  type ParseDispatch,
  type ParserState,
} from "./state.ts";
import { parseMatch } from "./match.ts";

/** The comparison operators, which bind looser than arithmetic. */
const COMPARISON_OPERATORS: OperatorToken[] = ["==", "!=", "<", "<=", ">", ">="];

/** A parsed type name: pointer levels followed by a base name. */
interface ParsedTypeName {
  /** The pointer levels written before the base name, outermost first. */
  pointers: TypePointerLevel[];
  /** The base type name. */
  name: BaseTypeName;
}

/**
 * Parses a token stream into a program AST.
 * @param tokens - The tokens to parse.
 * @param budget - Depth budget for tracking recursion.
 * @returns The parsed program or a diagnostic error.
 */
export function parse(tokens: Token[], budget: DepthBudget): Result<ProgramNode, Diagnostic> {
  const dispatch: ParseDispatch = { expression: parseExpression };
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
 * final statement, and after a block, if or while that ends in '}'.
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
      if (inBlock && kind === "variableDecl") {
        return Err(
          errorAtCurrent(state, "Block ends with a declaration", "'let' needs ';'", "add ';'"),
        );
      }
      hasTail = true;
    } else if (braced && (kind === "block" || kind === "if" || kind === "while")) {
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
 * Parses an optional single comparison between two additive expressions.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseComparison(state: ParserState): Result<AstNode, Diagnostic> {
  const left = parseAdditive(state);
  if (!left.ok || !isOperator(state, ...COMPARISON_OPERATORS)) return left;
  const op = consumeOperator(state);
  const right = parseAdditive(state);
  if (!right.ok) return right;
  if (isOperator(state, ...COMPARISON_OPERATORS)) {
    return Err(
      errorAtCurrent(
        state,
        "Chained comparison",
        "comparisons do not chain",
        "parenthesize one side, e.g. '(a < b) == c'",
      ),
    );
  }
  return Ok(binaryNode(op, left.value, right.value));
}

/**
 * Parses an additive expression: term (("+" | "-") term)*
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseAdditive(state: ParserState): Result<AstNode, Diagnostic> {
  let left = parseTerm(state);
  while (left.ok && isOperator(state, "+", "-")) {
    const op = consumeOperator(state);
    const right = parseTerm(state);
    if (!right.ok) return right;
    left = Ok(binaryNode(op, left.value, right.value));
  }
  return left;
}

/**
 * Parses a term: unary (("*" | "/" | "%") unary)*
 * Note: "*" can also be a dereference operator in prefix position, but here we only
 * handle it as multiplication in infix position. Prefix dereference is handled in parseUnary.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseTerm(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  let left = parseUnary(state);
  if (!left.ok) {
    depthExit(state.budget);
    return left;
  }
  // Since parseUnary already handles prefix "*", any "*" seen here is infix multiplication.
  while (isOperator(state, "*", "/", "%")) {
    const op = consumeOperator(state);
    const right = parseUnary(state);
    if (!right.ok) {
      depthExit(state.budget);
      return right;
    }
    left = Ok(binaryNode(op, left.value, right.value));
  }
  depthExit(state.budget);
  return left;
}

/**
 * Builds a binary node spanning both operands.
 * @param operator - The binary operator.
 * @param left - The left operand.
 * @param right - The right operand.
 * @returns The binary node.
 */
function binaryNode(operator: OperatorToken, left: AstNode, right: AstNode): AstNode {
  const span = { start: left.span.start, end: right.span.end };
  return { kind: "binary", operator, left, right, span };
}

/**
 * Parses a unary expression, then an optional postfix 'is' type test. The 'is'
 * binds tightest, so it applies to the whole unary operand, including '&', '*'
 * and '-' prefixes.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnary(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  const operand = parseUnaryOperand(state);
  if (!operand.ok || peek(state)?.kind !== "is") return operand;
  state.pos++;
  const typeName = parseTypeName(state);
  if (!typeName.ok) return typeName;
  return Ok({
    kind: "isType",
    operand: operand.value,
    pointers: typeName.value.pointers,
    name: typeName.value.name,
    span: spanFrom(state, first),
  });
}

/**
 * Parses the type name after 'is': a chain of '*' / '*mut' pointer levels, then
 * a base name from the shared table.
 * @param state - The parser state.
 * @returns The pointer levels and base name, or a diagnostic error.
 */
function parseTypeName(state: ParserState): Result<ParsedTypeName, Diagnostic> {
  const pointers: TypePointerLevel[] = [];
  while (isOperator(state, "*")) {
    state.pos++;
    let mutable = false;
    if (peek(state)?.kind === "mut") {
      mutable = true;
      state.pos++;
    }
    pointers.push({ mutable });
  }
  const token = peek(state);
  if (!token || token.kind !== "identifier" || !isTypeName(token.name)) {
    return Err(
      errorAtCurrent(
        state,
        "Expected a type name after 'is'",
        "only 'Bool', 'Int', suffixed integer widths like 'U8', and '*' / '*mut' pointer types are known",
        "write 'is Bool', 'is Int', 'is U8', 'is *Int', or 'is *mut Int'",
      ),
    );
  }
  state.pos++;
  return Ok({ pointers, name: token.name as BaseTypeName });
}

/**
 * Checks whether a word is one of the known base type names.
 * @param name - The identifier text.
 * @returns True when the word names a base type.
 */
function isTypeName(name: string): boolean {
  return BASE_TYPE_NAMES.includes(name as BaseTypeName);
}

/**
 * Parses a unary expression without its postfix 'is': "-" unary | "&" primary |
 * "*" unary | primary
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnaryOperand(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  if (peekOperator(state) === "-") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    const operand = parseUnary(state);
    depthExit(state.budget);
    if (!operand.ok) return operand;
    return Ok({
      kind: "unary",
      operator: "-",
      operand: operand.value,
      span: spanFrom(state, first),
    });
  }

  const token = peek(state);

  // Check for dereference operator: * unary
  if (token?.kind === "operator" && token.operator === "*") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    const operand = parseUnary(state);
    depthExit(state.budget);
    if (!operand.ok) return operand;
    return Ok({ kind: "deref", operand: operand.value, span: spanFrom(state, first) });
  }

  // Check for reference operator: & identifier or & mut identifier
  if (token?.kind === "ampersand") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    // Check if followed by 'mut' keyword
    let mutable = false;
    const maybeMut = peek(state);
    if (maybeMut && maybeMut.kind === "mut") {
      mutable = true;
      state.pos++;
    }
    const nameToken = peek(state);
    if (!nameToken || nameToken.kind !== "identifier") {
      depthExit(state.budget);
      return Err(
        errorAtCurrent(
          state,
          "Expected identifier after '&'",
          "only variables can be referenced",
          "write '&name'",
        ),
      );
    }
    state.pos++;
    depthExit(state.budget);
    return Ok({ kind: "ref", mutable, name: nameToken.name, span: spanFrom(state, first) });
  }

  return parsePrimary(state);
}

/**
 * Parses a primary expression: number | boolean | identifier | if-else | match | "(" expression ")" | "{" block "}"
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parsePrimary(state: ParserState): Result<AstNode, Diagnostic> {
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
  if (token.kind === "identifier") {
    state.pos++;
    return Ok({ kind: "variableRef", name: token.name, span: spanFrom(state, state.pos - 1) });
  }
  if (token.kind === "if") {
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
  if (token.kind === "leftParen") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    state.pos++;
    const expr = parseExpression(state);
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
  if (token.kind === "match") return parseMatch(state);
  if (token.kind === "leftBrace") return parseBlock(state);
  return Err(unexpectedTokenError(state));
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
    case "assign":
    case "compoundAssign":
    case "derefAssign":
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
 * Parses a statement: declaration, assignment, if, while, block, or expression.
 * In statement position '{' is always a block.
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
  if (token.kind === "leftBrace") return parseBlock(state);
  if (token.kind === "let") return parseDeclaration(state);
  return parseExpressionOrAssignment(state);
}

/**
 * Parses a variable declaration: let [mut] identifier = expression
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
  return Ok({ kind: "variableDecl", name: nameToken.name, mutable, init: init.value, span });
}

/**
 * Parses an expression, then treats it as an assignment target if '=' or a
 * compound operator follows. No backtracking is needed.
 * @param state - The parser state.
 * @returns The parsed statement node or a diagnostic error.
 */
function parseExpressionOrAssignment(state: ParserState): Result<StatementNode, Diagnostic> {
  const first = state.pos;
  const parsed = parseExpression(state);
  if (!parsed.ok) return parsed;
  const target = parsed.value;
  const next = peek(state);
  if (target.kind !== "variableRef" && target.kind !== "deref") return parsed;
  if (next?.kind !== "assign" && next?.kind !== "compoundAssign") return parsed;

  state.pos++;
  const value = parseExpression(state);
  if (!value.ok) return value;
  const fields = { value: value.value, span: spanFrom(state, first) };
  if (next.kind === "compoundAssign") {
    return Ok({ kind: "compoundAssign", operator: next.operator, target, ...fields });
  }
  return Ok(
    target.kind === "deref"
      ? { kind: "derefAssign", target, ...fields }
      : { kind: "assign", name: target.name, ...fields },
  );
}
