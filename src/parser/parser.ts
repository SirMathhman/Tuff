import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { createDepthBudget, depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type { OperatorToken, OperatorTokenInterface, Token } from "./lexer.ts";
import type { AstNode, StatementNode, ProgramNode } from "./ast.ts";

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
 * Parses a token stream into a program AST.
 * @param tokens - The tokens to parse.
 * @param budget - Optional depth budget for tracking recursion.
 * @returns The parsed program or a diagnostic error.
 */
export function parse(tokens: Token[], budget?: DepthBudget): Result<ProgramNode, Diagnostic> {
  const state = createParserState(tokens, budget);
  const body: StatementNode[] = [];

  while (state.pos < state.tokens.length) {
    const stmt = parseStatement(state);
    if (!stmt.ok) return stmt;
    body.push(stmt.value);

    // Blocks and if-else expressions are unique - they don't require a trailing semicolon
    // After them, the next statement can follow immediately
    const isBlockStmt = stmt.value.kind === "block";
    const isIfElseStmt = stmt.value.kind === "ifElse";
    const noSemicolonNeeded = isBlockStmt || isIfElseStmt;

    const sep = peek(state);
    if (sep && sep.kind === "semicolon") {
      state.pos++;
    } else if (noSemicolonNeeded) {
      // These statements don't need semicolons - continue to next statement
      // Do nothing, loop will continue
    } else if (state.pos < state.tokens.length) {
      return Err(unexpectedTokenError(state));
    }
  }

  return Ok({ kind: "program", body });
}

/**
 * Parses an expression: comparison (("+ " | "-") comparison)*
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseExpression(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());
  let left = parseComparison(state);
  if (!left.ok) {
    depthExit(state.budget);
    return left;
  }
  while (isOperator(state, "+", "-")) {
    const op = consumeOperator(state);
    const right = parseComparison(state);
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
 * Parses a comparison: term (comparisonOp term)*
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseComparison(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());
  let left = parseTerm(state);
  if (!left.ok) {
    depthExit(state.budget);
    return left;
  }
  while (isOperator(state, "==", "!=", "<", "<=", ">", ">=")) {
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
 * Note: "*" can also be a dereference operator in prefix position, but here we only
 * handle it as multiplication in infix position. Prefix dereference is handled in parseUnary.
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
  // Only treat "*" as multiplication if we're in an infix position (i.e., there's a left operand)
  // and the next token is not at the start of an expression
  while (isOperator(state, "/", "%") || (isOperator(state, "*") && !isStartOfExpression(state))) {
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
 * Checks if the current position is at the start of an expression (not infix).
 * This is used to distinguish between prefix dereference (*) and infix multiplication (*).
 * @param state - The parser state.
 * @returns True if we're at the start of an expression.
 */
function isStartOfExpression(state: ParserState): boolean {
  // If this is the first token, we're at the start
  if (state.pos === 0) return true;

  // Look backwards to see what came before
  const prevToken = state.tokens[state.pos - 1];
  if (!prevToken) return true;

  // After certain tokens, we expect a new expression (start of expression)
  // Before certain tokens, we expect an infix operator (not start of expression)
  const startTokens = ["semicolon", "leftParen", "leftBrace", "assign"];
  const infixTokens = ["operator", "identifier", "number", "rightParen", "rightBrace"];

  return startTokens.includes(prevToken.kind) || !infixTokens.includes(prevToken.kind);
}

/**
 * Parses a unary expression: "-" unary | "&" primary | "*" unary | primary
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseUnary(state: ParserState): Result<AstNode, Diagnostic> {
  if (peekOperator(state) === "-") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const operand = parseUnary(state);
    depthExit(state.budget);
    if (!operand.ok) return operand;
    return Ok({ kind: "unary", operator: "-", operand: operand.value });
  }

  const token = peek(state);

  // Check for dereference operator: * unary
  if (token?.kind === "operator" && token.operator === "*") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const operand = parseUnary(state);
    depthExit(state.budget);
    if (!operand.ok) return operand;
    return Ok({ kind: "deref", operand: operand.value });
  }

  // Check for reference operator: & identifier or &mut identifier
  if (token?.kind === "ampersand") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const mutable = token.mutable;
    const nameToken = peek(state);
    if (!nameToken || nameToken.kind !== "identifier") {
      depthExit(state.budget);
      return Err({ message: `Expected identifier after '&' at position ${sourceEnd(state)}` });
    }
    state.pos++;
    depthExit(state.budget);
    return Ok({ kind: "ref", mutable, name: nameToken.name });
  }

  return parsePrimary(state);
}

/**
 * Parses a primary expression: number | boolean | identifier | if-else | "(" expression ")" | "{" block "}"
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
  if (token.kind === "boolean") {
    state.pos++;
    return Ok({ kind: "booleanLiteral", value: token.value });
  }
  if (token.kind === "identifier") {
    state.pos++;
    return Ok({ kind: "variableRef", name: token.name });
  }
  if (token.kind === "if") {
    return parseIfElse(state);
  }
  if (token.kind === "leftParen") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const expr = parseExpression(state);
    depthExit(state.budget);
    if (!expr.ok) return expr;
    const closing = peek(state);
    if (!closing || closing.kind !== "rightParen") {
      return Err({ message: `Expected closing parenthesis at position ${sourceEnd(state)}` });
    }
    state.pos++;
    return expr;
  }
  if (token.kind === "leftBrace") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const block = parseBlock(state);
    depthExit(state.budget);
    if (!block.ok) return block;
    const closing = peek(state);
    if (!closing || closing.kind !== "rightBrace") {
      return Err({ message: `Expected closing brace at position ${sourceEnd(state)}` });
    }
    state.pos++;
    return block;
  }
  return Err(unexpectedTokenError(state));
}

/**
 * Parses an if-else expression: if (condition) consequent else alternate
 * Branches can be expressions or blocks (statements)
 * @param state - The parser state.
 * @returns The parsed if-else node or a diagnostic error.
 */
function parseIfElse(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());

  // Consume 'if' keyword
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    depthExit(state.budget);
    return Err({ message: `Expected '(' after 'if' at position ${sourceEnd(state)}` });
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
    return Err({ message: `Expected ')' after if condition at position ${sourceEnd(state)}` });
  }
  state.pos++;

  // Parse consequent - can be expression or block
  const consequent = parseBranch(state);
  if (!consequent.ok) {
    depthExit(state.budget);
    return consequent;
  }

  // Expect 'else'
  const elseToken = peek(state);
  if (!elseToken || elseToken.kind !== "else") {
    depthExit(state.budget);
    return Err({ message: `Expected 'else' after if consequent at position ${sourceEnd(state)}` });
  }
  state.pos++;

  // Parse alternate - can be expression or block
  const alternate = parseBranch(state);
  if (!alternate.ok) {
    depthExit(state.budget);
    return alternate;
  }

  depthExit(state.budget);
  return Ok({
    kind: "ifElse",
    condition: condition.value,
    consequent: consequent.value,
    alternate: alternate.value,
  });
}

/**
 * Parses a branch in an if-else: either an expression or a block with statements
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseBranch(state: ParserState): Result<AstNode, Diagnostic> {
  const token = peek(state);

  // If it's a block, parse it as a block statement
  if (token?.kind === "leftBrace") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const block = parseBlock(state);
    depthExit(state.budget);
    if (!block.ok) return block;

    const closing = peek(state);
    if (!closing || closing.kind !== "rightBrace") {
      return Err({ message: `Expected closing brace at position ${sourceEnd(state)}` });
    }
    state.pos++;

    return block;
  }

  // Otherwise, parse as expression
  return parseExpression(state);
}

/**
 * Parses a block: statement* where statements are separated by semicolons.
 * @param state - The parser state.
 * @returns The parsed block node or a diagnostic error.
 */
function parseBlock(state: ParserState): Result<AstNode, Diagnostic> {
  const body: StatementNode[] = [];

  while (true) {
    const token = peek(state);
    if (!token || token.kind === "rightBrace") break;

    const stmt = parseStatement(state);
    if (!stmt.ok) return stmt;
    body.push(stmt.value);

    const sep = peek(state);
    if (sep && sep.kind === "semicolon") {
      state.pos++;
    } else if (sep && sep.kind === "rightBrace") {
      break;
    } else {
      return Err({
        message: `Expected semicolon or closing brace at position ${sourceEnd(state)}`,
      });
    }
  }

  return Ok({ kind: "block", body });
}

/**
 * Parses a statement: let [mut] identifier = expression | identifier = expression | *expr = expression | block | expression
 * @param state - The parser state.
 * @returns The parsed statement node or a diagnostic error.
 */
function parseStatement(state: ParserState): Result<StatementNode, Diagnostic> {
  const token = peek(state);
  if (!token) {
    return Err({ message: `Unexpected end of input at position ${sourceEnd(state)}` });
  }

  // Check for block statement: { statements }
  // Use backtracking: try parsing as block, then check what follows
  if (token.kind === "leftBrace") {
    const savedPos = state.pos;

    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const block = parseBlock(state);
    depthExit(state.budget);

    if (block.ok) {
      const closing = peek(state);
      if (closing && closing.kind === "rightBrace") {
        state.pos++; // consume '}'

        // Check what comes after the block
        const afterBlock = peek(state);

        // If nothing follows, or semicolon/another statement starts, it's a block statement
        // If an operator follows, backtrack and let it be parsed as an expression
        const isBlockStatement =
          !afterBlock ||
          afterBlock.kind === "semicolon" ||
          afterBlock.kind === "rightBrace" ||
          afterBlock.kind === "identifier" ||
          afterBlock.kind === "let" ||
          afterBlock.kind === "if";

        if (isBlockStatement) {
          return block;
        }
      }
    }

    // Backtrack - this was not a block statement
    state.pos = savedPos;
  }

  if (token.kind === "let") {
    state.pos++;
    const mutable = token.mutable;
    const nameToken = peek(state);
    if (!nameToken || nameToken.kind !== "identifier") {
      return Err({ message: `Expected identifier after 'let' at position ${sourceEnd(state)}` });
    }
    state.pos++;

    const assignToken = peek(state);
    if (!assignToken || assignToken.kind !== "assign") {
      return Err({ message: `Expected '=' after variable name at position ${sourceEnd(state)}` });
    }
    state.pos++;

    const init = parseExpression(state);
    if (!init.ok) return init;

    return Ok({ kind: "variableDecl", name: nameToken.name, mutable, init: init.value });
  }

  // Check for dereference assignment: *identifier = expression
  // Since & targets are identifiers only, we can structurally check for this pattern
  if (token.kind === "operator" && token.operator === "*") {
    const nextToken = state.tokens[state.pos + 1];
    const afterNextToken = state.tokens[state.pos + 2];

    // Check if we have: * identifier =
    if (nextToken?.kind === "identifier" && afterNextToken?.kind === "assign") {
      const nameToken = nextToken; // Save the identifier token before advancing
      state.pos++; // consume '*'
      state.pos++; // consume identifier
      state.pos++; // consume '='

      const value = parseExpression(state);
      if (!value.ok) return value;

      return Ok({
        kind: "derefAssign",
        target: { kind: "variableRef", name: nameToken.name },
        value: value.value,
      });
    }
  }

  // Check for assignment: identifier = expression
  if (token.kind === "identifier") {
    const nextToken = state.tokens[state.pos + 1];
    if (nextToken && nextToken.kind === "assign") {
      state.pos++; // consume identifier
      state.pos++; // consume '='
      const value = parseExpression(state);
      if (!value.ok) return value;
      return Ok({ kind: "assign", name: token.name, value: value.value });
    }
  }

  const expr = parseExpression(state);
  if (!expr.ok) return expr;
  return Ok(expr.value);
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
  return (token as OperatorTokenInterface).operator;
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
