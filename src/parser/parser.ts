import { Err, Ok, type Result } from "../result.ts";
import { codedDiagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import type { Token } from "./tokens.ts";
import type {
  AstNode,
  BlockNode,
  DeclarationAnnotation,
  IfNode,
  ProgramNode,
  StatementNode,
  TypeAliasDeclNode,
  WhileNode,
} from "./ast.ts";
import { isTypeName, parseTypeName, parseWidthLimit } from "./typename.ts";
import {
  createParserState,
  currentSpan,
  endOfInputError,
  errorAtCurrent,
  peek,
  spanFrom,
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
 * @returns The parsed program or a diagnostic error.
 */
export function parse(tokens: Token[]): Result<ProgramNode, Diagnostic> {
  const dispatch: ParseDispatch = { expression: parseExpression, primary: parsePrimary };
  const state = createParserState(tokens, dispatch);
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
        (kind === "variableDecl" ||
          kind === "functionDecl" ||
          kind === "structDecl" ||
          kind === "typeAlias")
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
  const result = parseComparison(state);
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
 * Scans the type-argument list of a generic call: '<' name (',' name)* '>'
 * followed by '('. Nothing is consumed unless the whole shape matches, so a
 * '<' that opens a comparison or any other construct falls through untouched.
 * @param state - The parser state, positioned after the callee name.
 * @returns The type-argument names, or undefined when no generic call starts here.
 */
function scanTypeArgs(state: ParserState): string[] | undefined {
  const open = peek(state);
  if (!open || open.kind !== "operator" || open.operator !== "<") return undefined;
  const names: string[] = [];
  let p = state.pos + 1;
  for (;;) {
    const token = state.tokens[p];
    if (!token || token.kind !== "identifier") return undefined;
    names.push(token.name);
    p++;
    if (state.tokens[p]?.kind === "comma") {
      p++;
      continue;
    }
    break;
  }
  const close = state.tokens[p];
  if (!close || close.kind !== "operator" || close.operator !== ">") return undefined;
  if (state.tokens[p + 1]?.kind !== "leftParen") return undefined;
  state.pos = p + 1; // sit on '(' so parseCallArguments consumes it
  return names;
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

/**
 * Parses an if construct: if (condition) consequent [else alternate]
 * With an 'else' branch, neither branch may be a bare assignment or an if without 'else'.
 * @param state - The parser state.
 * @returns The parsed if node or a diagnostic error.
 */
function parseIf(state: ParserState): Result<IfNode, Diagnostic> {
  const first = state.pos;

  // Consume 'if' keyword
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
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
    return condition;
  }

  // Expect ')'
  const closeParen = peek(state);
  if (!closeParen || closeParen.kind !== "rightParen") {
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
    return consequent;
  }

  // 'else' is optional: without it, this is an if statement (no value)
  const tail = parseIfTail(state);
  if (!tail.ok) {
    return tail;
  }
  const alternate = tail.value;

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
  // Consume 'while' keyword
  const first = state.pos;
  state.pos++;

  // Expect '('
  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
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
    return condition;
  }

  // Expect ')'
  const closeParen = peek(state);
  if (!closeParen || closeParen.kind !== "rightParen") {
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
    case "typeAlias":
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
 * Reads the name of a 'lifetimes' block starting at the current position: the
 * word 'lifetimes', a name, and '{'. The word is recognized only here, so
 * 'lifetimes' stays an ordinary identifier everywhere else.
 * @param state - The parser state.
 * @returns The declared lifetime name, or undefined when no block starts here.
 */
function lifetimesBlockName(state: ParserState): string | undefined {
  const [word, name, open] = state.tokens.slice(state.pos, state.pos + 3);
  if (word?.kind !== "identifier" || word.name !== "lifetimes") return undefined;
  if (name?.kind !== "identifier" || open?.kind !== "leftBrace") return undefined;
  return name.name;
}

/**
 * Parses a 'lifetimes name { ... }' block. The name is a lifetime that pointer
 * types inside the block may tag, as in '*name I32'; it is in scope only for
 * the block's own statements, and nested blocks see every enclosing name. The
 * block itself is an ordinary block.
 * @param state - The parser state, positioned at 'lifetimes'.
 * @param name - The lifetime name the block declares.
 * @returns The parsed block node or a diagnostic error.
 */
function parseLifetimesBlock(state: ParserState, name: string): Result<BlockNode, Diagnostic> {
  if (isTypeName(name) || state.structNames.has(name) || state.typeAliasNames.has(name)) {
    return Err(
      codedDiagnostic(
        "syntax.lifetimeNameClash",
        `Lifetime name '${name}' is already a type name`,
        "a pointer tag and a type name would read the same word, so a lifetime cannot share a type's name",
        `choose a different lifetime name, e.g. 'lifetimes a { ... }'`,
        currentSpan(state),
      ),
    );
  }
  state.pos += 2; // consume 'lifetimes' and the name; the block's '{' follows
  state.lifetimes.push(name);
  const block = parseBlock(state);
  state.lifetimes.pop();
  return block;
}

/**
 * Parses a block: '{' sequence '}'.
 * @param state - The parser state, positioned at '{'.
 * @returns The parsed block node or a diagnostic error.
 */
function parseBlock(state: ParserState): Result<BlockNode, Diagnostic> {
  const first = state.pos;
  state.pos++;
  const sequence = parseSequence(state, true);
  if (!sequence.ok) return sequence;

  if (peek(state)?.kind !== "rightBrace") {
    return Err(errorAtCurrent(state, "Expected closing brace", "a '{' is still open", "add '}'"));
  }
  state.pos++;

  return Ok({ kind: "block", ...sequence.value, span: spanFrom(state, first) });
}

/**
 * Parses a type alias declaration: 'type' name '=' typeName. The name becomes
 * usable in every annotation position its target's own names are, and the
 * alias is a pure expansion: it names the target type itself.
 * @param state - The parser state, positioned at 'type'.
 * @returns The parsed declaration node or a diagnostic error.
 */
function parseTypeAlias(state: ParserState): Result<TypeAliasDeclNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume 'type'
  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected identifier after 'type'",
        "a type alias needs a name that is not a keyword",
        "write 'type Count = I32'",
      ),
    );
  }
  state.pos++;
  const assign = peek(state);
  if (!assign || assign.kind !== "assign") {
    return Err(
      errorAtCurrent(
        state,
        `Expected '=' after type name '${nameToken.name}'`,
        "a type alias names the annotation written after '='",
        "write '=' followed by the type, e.g. 'type Count = I32'",
      ),
    );
  }
  state.pos++;
  const annotation = parseTypeName(state, true);
  if (!annotation.ok) return annotation;
  return Ok({
    kind: "typeAlias",
    name: nameToken.name,
    annotation: annotation.value,
    span: spanFrom(state, first),
  });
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
  const lifetime = lifetimesBlockName(state);
  if (lifetime !== undefined) return parseLifetimesBlock(state, lifetime);
  if (token.kind === "let") return parseDeclaration(state);
  if (token.kind === "fn") return parseFunction(state);
  if (token.kind === "struct") return parseStructDecl(state);
  if (token.kind === "type") return parseTypeAlias(state);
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
