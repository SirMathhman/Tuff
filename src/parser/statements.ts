// Statement-level parsers, split from parser.ts so each file grows inside the
// size limits. The recursive expression and primary entry points live in
// parser.ts and reach these through state.dispatch, keeping imports one-way.
import type {
  BlockNode,
  DeclarationAnnotation,
  ForNode,
  IfNode,
  StatementNode,
  WhileNode,
} from "./ast.ts";
import {
  currentSpan,
  endOfInputError,
  errorAtCurrent,
  peek,
  spanFrom,
  unexpectedTokenError,
  type ParserState,
} from "./state.ts";
import { Ok, Err, type Result } from "../result.ts";
import { codedDiagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { isTypeName, parseTypeName } from "./typename.ts";
import { parseFunction, parseTypeAlias } from "./function.ts";
import { parseStructDecl } from "./structs.ts";
import { parseExpressionOrAssignment } from "./assignment.ts";

/**
 * Parses statements up to the end of input, or up to '}' inside a block.
 * A ';' separates statements and discards a value. It may be omitted after the
 * final statement, and after a block, if, while, struct or function that ends in '}'.
 * @param state - The parser state.
 * @param inBlock - Whether a '}' ends the sequence.
 * @returns The parsed statements or a diagnostic error.
 */
export function parseSequence(
  state: ParserState,
  inBlock: boolean,
): Result<ParsedSequence, Diagnostic> {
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
        kind === "for" ||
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
 * Parses an if construct: if (condition) consequent [else alternate]
 * With an 'else' branch, neither branch may be a bare assignment or an if without 'else'.
 * @param state - The parser state.
 * @returns The parsed if node or a diagnostic error.
 */
export function parseIf(state: ParserState): Result<IfNode, Diagnostic> {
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
  const condition = state.dispatch.expression(state);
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
  const condition = state.dispatch.expression(state);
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
 * Parses a for loop: 'for' '(' identifier 'in' expression ')' body. The loop
 * variable binds each element of the array or slice expression in the body.
 * @param state - The parser state, positioned at 'for'.
 * @returns The parsed for node, or a diagnostic error.
 */
function parseFor(state: ParserState): Result<ForNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume 'for'

  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '(' after 'for'",
        "a for loop's header is parenthesized",
        "write 'for (name in xs)'",
      ),
    );
  }
  state.pos++;

  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected a loop variable name after 'for ('",
        "the loop variable is a bare identifier bound to each element of the target",
        "write 'for (name in xs)' with a name",
      ),
    );
  }
  const name = nameToken.name;
  state.pos++;

  const inToken = peek(state);
  if (!inToken || inToken.kind !== "in") {
    return Err(
      errorAtCurrent(
        state,
        `Expected 'in' after '${name}'`,
        "a for loop writes 'for (name in target)', binding name to each element",
        `write 'in' after '${name}'`,
      ),
    );
  }
  state.pos++;

  const target = state.dispatch.expression(state);
  if (!target.ok) return target;

  const closeParen = peek(state);
  if (!closeParen || closeParen.kind !== "rightParen") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ')' after the for target",
        "the target's '(' is still open",
        "add ')'",
      ),
    );
  }
  state.pos++;

  const body = parseBranch(state);
  if (!body.ok) return body;

  return Ok({
    kind: "for",
    name,
    target: target.value,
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
export function parseBlock(state: ParserState): Result<BlockNode, Diagnostic> {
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
  if (token.kind === "for") return parseFor(state);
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
  return parseExpressionOrAssignment(state, state.dispatch.expression);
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

  const init = state.dispatch.expression(state);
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

/** The statements of a program or block. */
interface ParsedSequence {
  /** The statements in order. */
  body: StatementNode[];
  /** Whether the last statement is the sequence's result. */
  hasTail: boolean;
}
