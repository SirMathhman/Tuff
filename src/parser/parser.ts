import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit, MAX_DEPTH, type DepthBudget } from "../depth.ts";
import type { OperatorToken, OperatorTokenInterface, Token } from "./lexer.ts";
import type { AstNode, StatementNode, ProgramNode, IfStatementNode, WhileNode } from "./ast.ts";

/** The comparison operators, which bind looser than arithmetic. */
const COMPARISON_OPERATORS: OperatorToken[] = ["==", "!=", "<", "<=", ">", ">="];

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
 * @param budget - Depth budget for tracking recursion.
 * @returns A fresh parser state.
 */
function createParserState(tokens: Token[], budget: DepthBudget): ParserState {
  return { pos: 0, tokens, budget };
}

/**
 * Parses a token stream into a program AST.
 * @param tokens - The tokens to parse.
 * @param budget - Depth budget for tracking recursion.
 * @returns The parsed program or a diagnostic error.
 */
export function parse(tokens: Token[], budget: DepthBudget): Result<ProgramNode, Diagnostic> {
  const state = createParserState(tokens, budget);
  const body: StatementNode[] = [];

  while (state.pos < state.tokens.length) {
    const stmt = parseStatement(state);
    if (!stmt.ok) return stmt;
    body.push(stmt.value);

    // While loops and blocks don't require a trailing semicolon: their bodies are
    // parsed greedily, so a following statement simply becomes the next iteration's
    // input. Every other statement requires ';'.
    const noSemicolonNeeded = stmt.value.kind === "while" || stmt.value.kind === "block";

    const sep = peek(state);
    if (sep && sep.kind === "semicolon") {
      state.pos++;
    } else if (noSemicolonNeeded) {
      // This statement doesn't need a semicolon - continue to next statement
      // Do nothing, loop will continue
    } else if (state.pos < state.tokens.length) {
      return Err(unexpectedTokenError(state));
    }
  }

  return Ok({ kind: "program", body });
}

/**
 * Parses the tail of an if construct: an optional 'else' branch.
 * Returns undefined when there is no 'else' (making the construct an if statement).
 * @param state - The parser state.
 * @returns The parsed alternate branch, or undefined if no 'else' is present.
 */
function parseIfTail(state: ParserState): Result<StatementNode | undefined, Diagnostic> {
  const elseToken = peek(state);
  if (!elseToken || elseToken.kind !== "else") {
    return Ok(undefined);
  }
  state.pos++;

  // Parse alternate - can be any statement, expression, or block
  const altResult = parseBranch(state);
  if (!altResult.ok) return altResult;
  return Ok(altResult.value);
}

/**
 * Parses an expression: additive [comparisonOp additive]. Comparisons do not chain.
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseExpression(state: ParserState): Result<AstNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());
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
        "Chained comparison: a second comparison operator follows a comparison. " +
          "Comparisons do not chain. Fix: parenthesize one side, e.g. '(a < b) == c'.",
      ),
    );
  }
  return Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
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
    left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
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
  if (!depthEnter(state.budget)) return Err(tooDeepError());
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
    left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
  }
  depthExit(state.budget);
  return left;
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

  // Check for reference operator: & identifier or & mut identifier
  if (token?.kind === "ampersand") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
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
      return Err(errorAtCurrent(state, "Expected identifier after '&'"));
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
    return Err({ message: "Unexpected end of input" });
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
    // In expression position, 'if' is always an if-else expression requiring an 'else' branch
    const result = parseIfElse(state);
    if (!result.ok) return result;
    if (result.value.kind === "ifStatement") {
      return Err(
        errorAtCurrent(state, "Expected 'else' after if consequent in expression position"),
      );
    }
    return Ok(result.value);
  }
  if (token.kind === "leftParen") {
    if (!depthEnter(state.budget)) return Err(tooDeepError());
    state.pos++;
    const expr = parseExpression(state);
    depthExit(state.budget);
    if (!expr.ok) return expr;
    const closing = peek(state);
    if (!closing || closing.kind !== "rightParen") {
      return Err(errorAtCurrent(state, "Expected closing parenthesis"));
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
      return Err(errorAtCurrent(state, "Expected closing brace"));
    }
    state.pos++;
    return block;
  }
  return Err(unexpectedTokenError(state));
}

/**
 * Parses an if construct: if (condition) consequent [else alternate]
 * Returns an if-else expression when an 'else' branch is present, otherwise an if statement.
 * Expression branches are parsed as expressions; statement branches as statements.
 * @param state - The parser state.
 * @returns The parsed if node or a diagnostic error.
 */
function parseIfElse(state: ParserState): Result<AstNode | IfStatementNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());

  // Consume 'if' keyword
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    depthExit(state.budget);
    return Err(errorAtCurrent(state, "Expected '(' after 'if'"));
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
    return Err(errorAtCurrent(state, "Expected ')' after if condition"));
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
  if (alternate === undefined) {
    return Ok({ kind: "ifStatement", condition: condition.value, consequent: consequent.value });
  }
  // An if-else expression requires expression branches; reject statement-only branches
  if (!isExpressionNode(consequent.value) || !isExpressionNode(alternate)) {
    return Err(errorAtCurrent(state, "If-else expression branches must be expressions or blocks"));
  }
  return Ok({
    kind: "ifElse",
    condition: condition.value,
    consequent: consequent.value as AstNode,
    alternate: alternate as AstNode,
  });
}

/**
 * Parses a while loop statement: while (condition) body
 * The condition must be parenthesized; the body is any statement or block.
 * @param state - The parser state.
 * @returns The parsed while node or a diagnostic error.
 */
function parseWhile(state: ParserState): Result<WhileNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());

  // Consume 'while' keyword
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    depthExit(state.budget);
    return Err(errorAtCurrent(state, "Expected '(' after 'while'"));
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
    return Err(errorAtCurrent(state, "Expected ')' after while condition"));
  }
  state.pos++;

  // Parse body - can be any statement or block
  const body = parseBranch(state);
  depthExit(state.budget);
  if (!body.ok) return body;

  return Ok({ kind: "while", condition: condition.value, body: body.value });
}

/**
 * Checks whether a parsed branch node is valid in an if-else expression branch.
 * Blocks are allowed; declaration and assignment statements are not.
 * @param node - The parsed branch node.
 * @returns True if the node can appear in an if-else expression branch.
 */
function isExpressionNode(node: StatementNode): boolean {
  switch (node.kind) {
    case "variableDecl":
    case "assign":
    case "compoundAssign":
    case "derefAssign":
    case "ifStatement":
      return false;
    default:
      return true;
  }
}

/**
 * Parses a branch in an if construct: any statement (declaration, assignment, etc.),
 * an expression, or a block with statements
 * @param state - The parser state.
 * @returns The parsed AST node or a diagnostic error.
 */
function parseBranch(state: ParserState): Result<StatementNode, Diagnostic> {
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
      return Err(errorAtCurrent(state, "Expected closing brace"));
    }
    state.pos++;

    return block;
  }

  // Otherwise, parse as a statement (covers declarations, assignments, and expressions)
  return parseStatement(state);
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
      // A trailing block or while loop needs no separator before the closing
      // brace (its body is parsed greedily). Any other final statement requires ';'.
      if (stmt.value.kind === "block" || stmt.value.kind === "while") break;
      return Err(unexpectedTokenError(state));
    } else {
      return Err(unexpectedTokenError(state));
    }
  }

  return Ok({ kind: "block", body });
}

/**
 * Parses a statement: let [mut] identifier = expression | identifier = expression | *expr = expression | block | if statement | expression
 * @param state - The parser state.
 * @returns The parsed statement node or a diagnostic error.
 */
function parseStatement(state: ParserState): Result<StatementNode, Diagnostic> {
  const token = peek(state);
  if (!token) {
    return Err({ message: "Unexpected end of input" });
  }

  // Check for if statement: if (condition) consequent [else alternate]
  // Without an 'else' branch this is an if statement; with one it is an if-else expression
  // whose value can be used (e.g., as the last expression of a program).
  if (token.kind === "if") {
    return parseIfElse(state);
  }

  // Check for while loop statement: while (condition) body
  if (token.kind === "while") {
    return parseWhile(state);
  }

  // Check for block statement: { statements }
  // In statement position, '{' is unconditionally a block. Braced grouping expressions are
  // only available in expression position (e.g., inside parentheses or as an operand).
  if (token.kind === "leftBrace") {
    return parseBlockStatement(state);
  }

  if (token.kind === "let") {
    return parseDeclaration(state);
  }

  const assignment = tryParseAssignment(state);
  if (assignment) return assignment;

  const expr = parseExpression(state);
  if (!expr.ok) return expr;
  return Ok(expr.value);
}

/**
 * Parses a block statement: { statements }
 * @param state - The parser state.
 * @returns The parsed block node or a diagnostic error.
 */
function parseBlockStatement(state: ParserState): Result<StatementNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError());
  state.pos++;
  const block = parseBlock(state);
  depthExit(state.budget);
  if (!block.ok) return block;

  const closing = peek(state);
  if (!closing || closing.kind !== "rightBrace") {
    return Err(errorAtCurrent(state, "Expected closing brace"));
  }
  state.pos++; // consume '}'

  return block;
}

/**
 * Parses a variable declaration: let [mut] identifier = expression
 * @param state - The parser state.
 * @returns The parsed declaration node or a diagnostic error.
 */
function parseDeclaration(state: ParserState): Result<StatementNode, Diagnostic> {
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
    return Err(errorAtCurrent(state, "Expected identifier after 'let'"));
  }
  state.pos++;

  const assignToken = peek(state);
  if (!assignToken || assignToken.kind !== "assign") {
    return Err(errorAtCurrent(state, "Expected '=' after variable name"));
  }
  state.pos++;

  const init = parseExpression(state);
  if (!init.ok) return init;

  return Ok({ kind: "variableDecl", name: nameToken.name, mutable, init: init.value });
}

/**
 * Attempts to parse an assignment statement at the current position:
 * *identifier = expression | identifier = expression | identifier op= expression
 * @param state - The parser state.
 * @returns The parsed assignment node, or undefined if the position is not an assignment.
 */
function tryParseAssignment(state: ParserState): Result<StatementNode, Diagnostic> | undefined {
  const token = peek(state)!;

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
    return undefined;
  }

  // Check for assignment: identifier = expression or identifier += expression
  if (token.kind === "identifier") {
    const nextToken = state.tokens[state.pos + 1];
    if (nextToken && nextToken.kind === "assign") {
      state.pos++; // consume identifier
      state.pos++; // consume '='
      const value = parseExpression(state);
      if (!value.ok) return value;
      return Ok({ kind: "assign", name: token.name, value: value.value });
    }
    if (nextToken && nextToken.kind === "compoundAssign") {
      const operator = nextToken.operator;
      state.pos++; // consume identifier
      state.pos++; // consume compound assignment operator
      const value = parseExpression(state);
      if (!value.ok) return value;
      return Ok({ kind: "compoundAssign", name: token.name, operator, value: value.value });
    }
  }
  return undefined;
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
  if (token && "start" in token && "end" in token) {
    return { message: "Unexpected token", span: { start: token.start, end: token.end } };
  }
  return { message: "Unexpected token" };
}

/**
 * Creates a diagnostic error for exceeding the depth limit.
 * @returns A diagnostic error.
 */
function tooDeepError(): Diagnostic {
  return { message: `Expression nesting too deep (max ${MAX_DEPTH})` };
}

/**
 * Creates a diagnostic error with a message and optional span from current position.
 * @param state - The parser state.
 * @param message - The error message.
 * @returns A diagnostic error with span if available.
 */
function errorAtCurrent(state: ParserState, message: string): Diagnostic {
  const token = peek(state);
  if (token && "start" in token && "end" in token) {
    return { message, span: { start: token.start, end: token.end } };
  }
  return { message };
}
