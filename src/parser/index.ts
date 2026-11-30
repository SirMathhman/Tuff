import type {
  BinOp,
  Block,
  CompOp,
  Expression,
  IfExpression,
  LetStatement,
  MatchCase,
  MatchPattern,
  Program,
  Statement,
  WhileStatement,
} from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Token } from "../lexer.ts";
import type { Result } from "../result.ts";

/**
 * A cursor over the token stream.
 *
 * @purpose Tracks the parser's position so the grammar rules can share one stream.
 */
interface Cursor {
  tokens: Token[];
  index: number;
}

/**
 * Reads the token at the cursor without advancing.
 *
 * @param cursor - The cursor to peek at.
 * @returns The current token; the stream always ends in EOF, so this never fails.
 * @purpose Lets a grammar rule inspect what comes next before committing to a branch.
 */
function peek(cursor: Cursor): Token {
  const token = cursor.tokens[cursor.index];
  return token ?? { type: "EOF", position: cursor.tokens.length };
}

/**
 * Advances the cursor past the current token.
 *
 * @param cursor - The cursor to advance.
 * @purpose Moves the parser forward after a rule has consumed a token.
 */
function advance(cursor: Cursor): void {
  cursor.index += 1;
}

/**
 * Parses a token stream into a Tuff program.
 *
 * @param tokens - The token stream produced by {@link lex}.
 * @returns The parsed program on success, or a parse diagnostic on the first grammar violation.
 * @purpose Builds the AST for `program := stmt* expr?`, `stmt := 'let' ['mut'] IDENT '=' expr ';' | IDENT ('=' | '+=' | '-=' | '*=' | '/=') expr ';' | block-stmt | 'if' '(' expr ')' stmt-form | 'while' '(' expr ')' (block | stmt)`, `expression := or ('||' or)*`, `or := and ('&&' and)*`, `and := relational`, `relational := not (('<' | '<=' | '>' | '>=' | '==' | '!=') not)*`, `not := '!' not | additive`, `additive := term (('+' | '-') term)*`, `term := factor (('*' | '/') factor)*`, `factor := INT | TRUE | FALSE | IDENT ('=' expression)? | '-' factor | 'if' '(' expression ')' expression ['else' expression] | 'match' '(' expression ')' '{' case+ '}' | '(' expression ')' | block`, `case := 'case' (INT | TRUE | FALSE | '_') '=>' expression ';'`, `block := '{' stmt* expr? '}'`; a block is a statement when its body ends in `;}` (nothing between the final `;` and the closing `}`), otherwise it is an expression.
 */
export function parse(tokens: Token[]): Result<Program, TuffError> {
  const cursor: Cursor = { tokens, index: 0 };
  const program = parseProgram(cursor);
  if (!program.ok) {
    return program;
  }
  const rest = peek(cursor);
  if (rest.type !== "EOF") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: `unexpected ${describeToken(rest)}`,
        position: rest.position,
        hint: "remove the extra tokens or close any open groups",
      },
    };
  }
  return { ok: true, value: program.value };
}

/**
 * Parses one statement in statement position, or reports that the current
 * token does not start a statement.
 *
 * This is the single statement rule shared by the program loop and the
 * while-body parser, so the two can never drift apart.
 *
 * @param cursor - The shared token cursor.
 * @returns The parsed statement, `null` when the current token starts no
 *   statement (the caller decides what that means), or a parse diagnostic.
 * @purpose Shared statement-position dispatch for programs and while bodies.
 */
function parseStatement(cursor: Cursor): Result<Statement | null, TuffError> {
  const head = peek(cursor);
  if (head.type === "LET") {
    return parseLetStatement(cursor);
  }
  if (
    head.type === "IDENT" &&
    (peekAt(cursor, 1).type === "EQ" || compoundOp(peekAt(cursor, 1)) !== null)
  ) {
    return parseAssignStatement(cursor);
  }
  if (head.type === "LBRACE" && isStatementBlock(cursor)) {
    return parseBlock(cursor);
  }
  if (head.type === "IF") {
    const statement = parseIfExpression(cursor, true);
    if (!statement.ok) {
      return statement;
    }
    // In statement position an if is an if-statement: its branches are
    // statements, not value-producing expressions.
    return { ok: true, value: statement.value as IfExpression };
  }
  if (head.type === "WHILE") {
    return parseWhileStatement(cursor);
  }
  return { ok: true, value: null };
}

/**
 * Parses a sequence of statements followed by an optional trailing expression.
 *
 * @param cursor - The shared token cursor.
 * @returns The parsed program shape, or a parse diagnostic.
 * @purpose Handles both top-level source and the body of a `{ }` block.
 */
function parseProgram(cursor: Cursor): Result<Program, TuffError> {
  const statements: Statement[] = [];
  while (true) {
    const statement = parseStatement(cursor);
    if (!statement.ok) {
      return statement;
    }
    if (statement.value === null) {
      break;
    }
    statements.push(statement.value);
  }
  let tail: Expression | null = null;
  if (
    peek(cursor).type !== "EOF" &&
    peek(cursor).type !== "RPAREN" &&
    peek(cursor).type !== "RBRACE"
  ) {
    const expression = parseOr(cursor, null);
    if (!expression.ok) {
      return expression;
    }
    tail = expression.value;
  }
  return { ok: true, value: { statements, tail } };
}

/**
 * Parses a `{ ... }` block: `'{' stmt* expr? '}'`.
 *
 * @param cursor - The shared token cursor positioned on the opening `{`.
 * @returns The parsed block, or a parse diagnostic.
 * @purpose Shared by the expression grammar and the statement loop so a block parses identically in either position.
 */
function parseBlock(cursor: Cursor): Result<Block, TuffError> {
  const open = peek(cursor);
  advance(cursor);
  const body = parseProgram(cursor);
  if (!body.ok) {
    return body;
  }
  const close = peek(cursor);
  if (close.type !== "RBRACE") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '}'",
        position: close.position,
        hint: "add a matching closing delimiter after the block",
      },
    };
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "block",
      statements: body.value.statements,
      tail: body.value.tail,
      position: open.position,
    },
  };
}

/**
 * Reads the text carried by a token.
 *
 * @param token - A token known to carry text, such as an integer literal or identifier.
 * @returns The token's text; an empty string when the token carries none.
 * @purpose Gives the grammar rules a plain string without repeating undefined checks.
 */
function tokenValue(token: Token): string {
  return token.value ?? "";
}

/**
 * Reads the token `offset` positions ahead of the cursor without advancing.
 *
 * @param cursor - The cursor to read from.
 * @param offset - How many tokens ahead to look.
 * @returns The token at that distance; EOF when past the end of the stream.
 * @purpose Lets a rule disambiguate statement kinds by looking one token ahead.
 */
function peekAt(cursor: Cursor, offset: number): Token {
  const token = cursor.tokens[cursor.index + offset];
  return token ?? { type: "EOF", position: cursor.tokens.length };
}

/**
 * Decide whether the `{ ... }` block at the cursor acts as a statement rather than an expression.
 *
 * @param cursor - The cursor positioned on the opening `{`.
 * @returns True when there is nothing between the block's final `;` and its closing `}` — i.e., the token immediately before the matching `}` is a semicolon.
 * @purpose A block whose body ends in `;}` is a statement; a block with a trailing expression (or no trailing semicolon) remains an expression.
 */
function isStatementBlock(cursor: Cursor): boolean {
  let depth = 0;
  let i = cursor.index;
  while (i < cursor.tokens.length) {
    const t = peekAt(cursor, i - cursor.index);
    if (t.type === "LBRACE") {
      depth++;
    } else if (t.type === "RBRACE") {
      depth--;
      if (depth === 0) {
        return (
          i > cursor.index &&
          peekAt(cursor, i - cursor.index - 1).type === "SEMICOLON"
        );
      }
    }
    i++;
  }
  return false;
}

/**
 * Parses a `let` statement: `'let' ['mut'] IDENT '=' expr ';'`.
 *
 * @param cursor - The shared token cursor.
 * @returns The parsed statement, or a parse diagnostic.
 * @purpose Binds a name to the value of an initializer expression, optionally mutable.
 */
function parseLetStatement(cursor: Cursor): Result<LetStatement, TuffError> {
  const letToken = peek(cursor);
  advance(cursor);
  let mutable = false;
  if (peek(cursor).type === "MUT") {
    mutable = true;
    advance(cursor);
  }
  const name = peek(cursor);
  if (name.type !== "IDENT") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected a variable name after 'let'",
        position: name.position,
        hint: "give the variable a name made of letters, digits, and underscores",
      },
    };
  }
  advance(cursor);
  const eq = peek(cursor);
  if (eq.type !== "EQ") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '=' after the variable name",
        position: eq.position,
        hint: "assign the variable with 'let name = value'",
      },
    };
  }
  advance(cursor);
  const initializer = parseOr(cursor, null);
  if (!initializer.ok) {
    return initializer;
  }
  const semi = peek(cursor);
  if (semi.type !== "SEMICOLON") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ';' after the initializer",
        position: semi.position,
        hint: "end the let statement with ';'",
      },
    };
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "let",
      name: tokenValue(name),
      mutable,
      initializer: initializer.value,
      position: letToken.position,
    },
  };
}

/**
 * Parses an assignment statement: `IDENT ('=' | '+=' | '-=' | '*=' | '/=') expr ';'`.
 *
 * @param cursor - The shared token cursor.
 * @returns The parsed statement, or a parse diagnostic.
 * @purpose Rebinds an existing mutable variable to a new value; a compound operator desugars to `target = target op value`.
 */
function parseAssignStatement(cursor: Cursor): Result<Statement, TuffError> {
  const target = peek(cursor);
  advance(cursor);
  const opToken = peek(cursor);
  const compound = compoundOp(opToken);
  advance(cursor);
  const value = parseOr(cursor, null);
  if (!value.ok) {
    return value;
  }
  const semi = peek(cursor);
  if (semi.type !== "SEMICOLON") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ';' after the assigned value",
        position: semi.position,
        hint: "end the assignment with ';'",
      },
    };
  }
  advance(cursor);
  const ref = {
    kind: "var" as const,
    name: tokenValue(target),
    position: target.position,
  };
  return {
    ok: true,
    value: {
      kind: "assign",
      target: ref,
      value:
        compound === null
          ? value.value
          : {
              kind: "binop",
              op: compound,
              left: ref,
              right: value.value,
              position: opToken.position,
            },
      position: target.position,
    },
  };
}

/**
 * Maps a token to its compound-assignment operator symbol, if it is one.
 *
 * @param token - The token to inspect.
 * @returns The operator symbol for `+=`, `-=`, `*=`, or `/=`, or null for any other token.
 * @purpose Lets the statement loop and the assignment rule recognize compound operators in one place.
 */
function compoundOp(token: Token): BinOp | null {
  switch (token.type) {
    case "PLUS_EQ":
      return "+";
    case "MINUS_EQ":
      return "-";
    case "MULTIPLY_EQ":
      return "*";
    case "DIVIDE_EQ":
      return "/";
    default:
      return null;
  }
}

/**
 * Parses a `while` statement: `'while' '(' expression ')' body`.
 *
 * @param cursor - The shared token cursor positioned on the `while` keyword.
 * @returns The parsed while statement, or a parse diagnostic.
 * @purpose Repeats its single-statement body while a parenthesized boolean condition holds.
 */
function parseWhileStatement(
  cursor: Cursor,
): Result<WhileStatement, TuffError> {
  const whileToken = peek(cursor);
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '(' after 'while'",
        position: open.position,
        hint: "wrap the condition in parentheses: 'while (condition) body'",
      },
    };
  }
  advance(cursor);
  const condition = parseOr(cursor, null);
  if (!condition.ok) {
    return condition;
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ')' after the condition",
        position: close.position,
        hint: "close the condition's parentheses before the body",
      },
    };
  }
  advance(cursor);
  const body = parseWhileBody(cursor);
  if (!body.ok) {
    return body;
  }
  return {
    ok: true,
    value: {
      kind: "while",
      condition: condition.value,
      body: body.value,
      position: whileToken.position,
    },
  };
}

/**
 * Parses a while loop's body: a `{ ... }` block, or one self-terminating statement.
 *
 * @param cursor - The shared token cursor positioned on the body's first token.
 * @returns The parsed body statement, or a parse diagnostic.
 * @purpose Delegates to the shared statement rule so a while body accepts exactly the statements a program body does, but requires one of them.
 */
function parseWhileBody(cursor: Cursor): Result<Statement, TuffError> {
  const statement = parseStatement(cursor);
  if (!statement.ok) {
    return statement;
  }
  const body = statement.value;
  if (body !== null) {
    return { ok: true, value: body };
  }
  const head = peek(cursor);
  return {
    ok: false,
    error: {
      kind: "parse",
      message: "expected a statement after the condition",
      position: head.position,
      hint: "give the loop a body: a '{ ... }' block or a single statement ending in ';'",
    },
  };
}

/**
 * Parses a logical-or expression: `and ('||' and)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines logical-and expressions with `||` at the lowest precedence level.
 */
function parseOr(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  let left = parseAnd(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "LOGICAL_OR") {
    const opToken = peek(cursor);
    advance(cursor);
    const right = parseAnd(cursor, null);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "logical_or",
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a logical-and expression: `relational ('&&' relational)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines relational expressions with `&&` between `||` and comparisons.
 */
function parseAnd(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  let left = parseRelational(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "LOGICAL_AND") {
    const opToken = peek(cursor);
    advance(cursor);
    const right = parseRelational(cursor, null);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "logical_and",
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a negated expression: `'!' not | additive`.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Applies `!` between comparisons and arithmetic so it binds tighter than comparisons but looser than `+` and `*`.
 */
function parseNot(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  if (peek(cursor).type === "NOT") {
    const opToken = peek(cursor);
    advance(cursor);
    const operand = parseNot(cursor, null);
    if (!operand.ok) {
      return operand;
    }
    return {
      ok: true,
      value: {
        kind: "unary",
        op: "!",
        operand: operand.value,
        position: opToken.position,
      },
    };
  }
  return parseAdditive(cursor, precedingOp);
}

/**
 * Parses a relational expression: `not (('<' | '<=' | '>' | '>=' | '==' | '!=') not)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines negated expressions with comparison operators between arithmetic and logical operators.
 */
function parseRelational(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  let left = parseNot(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (true) {
    const opToken = peek(cursor);
    const op = comparisonOp(opToken);
    if (op === null) {
      break;
    }
    advance(cursor);
    const right = parseNot(cursor, null);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "comparison",
        op,
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Maps a token to its comparison operator symbol, if it is one.
 *
 * @param token - The token to inspect.
 * @returns The operator symbol for `<`, `<=`, `>`, `>=`, `==`, or `!=`, or null for any other token.
 * @purpose Lets the relational loop both recognize and read its operators in one place.
 */
function comparisonOp(token: Token): CompOp | null {
  switch (token.type) {
    case "LT":
      return "<";
    case "LTE":
      return "<=";
    case "GT":
      return ">";
    case "GTE":
      return ">=";
    case "EQEQ":
      return "==";
    case "NEQ":
      return "!=";
    default:
      return null;
  }
}

/**
 * Parses an additive expression: `term (('+' | '-') term)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines multiplicative terms with `+` and `-`.
 */
function parseAdditive(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  let left = parseTerm(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "PLUS" || peek(cursor).type === "MINUS") {
    const opToken = peek(cursor);
    const op = opToken.type === "PLUS" ? "+" : "-";
    advance(cursor);
    const right = parseTerm(cursor, op);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "binop",
        op,
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a multiplicative term: `factor (('*' | '/') factor)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this term, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines factors with `*` and `/` at the higher precedence level.
 */
function parseTerm(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  let left = parseFactor(cursor, precedingOp);
  if (!left.ok) {
    return left;
  }
  while (peek(cursor).type === "MULTIPLY" || peek(cursor).type === "DIVIDE") {
    const opToken = peek(cursor);
    const op = opToken.type === "MULTIPLY" ? "*" : "/";
    advance(cursor);
    const right = parseFactor(cursor, op);
    if (!right.ok) {
      return right;
    }
    left = {
      ok: true,
      value: {
        kind: "binop",
        op,
        left: left.value,
        right: right.value,
        position: opToken.position,
      },
    };
  }
  return left;
}

/**
 * Parses a factor: an integer literal, a variable reference, a negation, a grouped expression, or a block.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this factor, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Handles the atomic units of the grammar: literals, names, and grouped sub-expressions.
 */
function parseFactor(
  cursor: Cursor,
  precedingOp: "+" | "-" | "*" | "/" | null,
): Result<Expression, TuffError> {
  const token = peek(cursor);
  if (token.type === "INT") {
    advance(cursor);
    return {
      ok: true,
      value: { kind: "int", value: Number(tokenValue(token)) },
    };
  }
  if (token.type === "TRUE" || token.type === "FALSE") {
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "bool",
        value: token.type === "TRUE",
        position: token.position,
      },
    };
  }
  if (token.type === "IDENT") {
    const identPosition = token.position;
    advance(cursor);
    if (peek(cursor).type === "EQ") {
      // A simple assignment is an expression: 'name = value'. Compound
      // assignments ('+=' and friends) remain statement-only.
      advance(cursor);
      const value = parseOr(cursor, null);
      if (!value.ok) {
        return value;
      }
      return {
        ok: true,
        value: {
          kind: "assign",
          target: {
            kind: "var",
            name: tokenValue(token),
            position: identPosition,
          },
          value: value.value,
          position: identPosition,
        },
      };
    }
    return {
      ok: true,
      value: { kind: "var", name: tokenValue(token), position: identPosition },
    };
  }
  if (token.type === "MINUS") {
    advance(cursor);
    const operand = parseFactor(cursor, null);
    if (!operand.ok) {
      return operand;
    }
    return {
      ok: true,
      value: {
        kind: "unary",
        op: "-",
        operand: operand.value,
        position: token.position,
      },
    };
  }
  if (token.type === "IF") {
    return parseIfExpression(cursor, false);
  }
  if (token.type === "MATCH") {
    return parseMatchExpression(cursor);
  }
  if (token.type === "LPAREN") {
    advance(cursor);
    const inner = parseOr(cursor, null);
    if (!inner.ok) {
      return inner;
    }
    const close = peek(cursor);
    if (close.type !== "RPAREN") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected ')'",
          position: close.position,
          hint: "add a matching closing delimiter after the grouped expression",
        },
      };
    }
    advance(cursor);
    return { ok: true, value: inner.value };
  }
  if (token.type === "LBRACE") {
    return parseBlock(cursor);
  }
  const message =
    precedingOp !== null
      ? `expected an expression after '${precedingOp}'`
      : token.type === "EOF"
        ? "expected an expression"
        : `unexpected ${describeToken(token)}`;
  return {
    ok: false,
    error: {
      kind: "parse",
      message,
      position: token.position,
      hint: "an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression",
    },
  };
}

/**
 * Parses an if-expression: `'if' '(' expression ')' expression ['else' expression]`.
 *
 * @param cursor - The shared token cursor.
 * @param allowMissingElse - Whether a missing else branch is permitted; only if-statements (statement position) may omit it, and an expression then-branch must then be terminated by ';'.
 * @returns The parsed if-expression, or a parse diagnostic.
 * @purpose Selects one of two branch expressions based on a parenthesized boolean condition.
 */
function parseIfExpression(
  cursor: Cursor,
  allowMissingElse: boolean,
): Result<Expression, TuffError> {
  const ifToken = peek(cursor);
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '(' after 'if'",
        position: open.position,
        hint: "wrap the condition in parentheses: 'if (condition) then else other'",
      },
    };
  }
  advance(cursor);
  const condition = parseOr(cursor, null);
  if (!condition.ok) {
    return condition;
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ')' after the condition",
        position: close.position,
        hint: "close the condition's parentheses before the then branch",
      },
    };
  }
  advance(cursor);
  const thenBranch = parseOr(cursor, null);
  if (!thenBranch.ok) {
    return thenBranch;
  }
  const elseToken = peek(cursor);
  let elseBranch: Expression | null = null;
  if (elseToken.type === "ELSE") {
    advance(cursor);
    const branch = parseOr(cursor, null);
    if (!branch.ok) {
      return branch;
    }
    elseBranch = branch.value;
  } else if (!allowMissingElse) {
    // In expression position the else branch is always required.
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected 'else' after the then branch",
        position: elseToken.position,
        hint: "add an 'else' branch: 'if (condition) then else other'",
      },
    };
  } else if (thenBranch.value.kind === "block") {
    // In statement position a block then-branch delimits itself, so a missing
    // else leaves the following tokens to the statement loop or the tail.
  } else if (elseToken.type !== "SEMICOLON") {
    // An expression then-branch must be terminated by ';' so the if-statement
    // ends where the statement does.
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ';' after the then branch",
        position: elseToken.position,
        hint: "end the if-statement with ';', or add an 'else' branch: 'if (condition) then else other'",
      },
    };
  } else {
    advance(cursor);
  }
  return {
    ok: true,
    value: {
      kind: "if",
      condition: condition.value,
      thenBranch: thenBranch.value,
      elseBranch,
      position: ifToken.position,
    },
  };
}

/**
 * Parses a match expression: `'match' '(' expression ')' '{' case+ '}'`.
 *
 * Each case is `'case' pattern '=>' expression ';'`, where a pattern is an
 * integer literal, a boolean literal, or the `_` wildcard. Every case body
 * must be terminated by `;`.
 *
 * @param cursor - The shared token cursor, positioned at the `match` keyword.
 * @returns The parsed match expression, or a parse diagnostic.
 * @purpose Selects one arm's value by comparing a subject against each pattern in order.
 */
function parseMatchExpression(cursor: Cursor): Result<Expression, TuffError> {
  const matchToken = peek(cursor);
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '(' after 'match'",
        position: open.position,
        hint: "wrap the subject in parentheses: 'match (subject) { case ... => ...; }'",
      },
    };
  }
  advance(cursor);
  const subject = parseOr(cursor, null);
  if (!subject.ok) {
    return subject;
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected ')' after the subject",
        position: close.position,
        hint: "close the subject's parentheses before the cases",
      },
    };
  }
  advance(cursor);
  const brace = peek(cursor);
  if (brace.type !== "LBRACE") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '{' after the subject",
        position: brace.position,
        hint: "open the case list with '{': 'match (subject) { case ... => ...; }'",
      },
    };
  }
  advance(cursor);
  const cases: MatchCase[] = [];
  for (;;) {
    const head = peek(cursor);
    if (head.type === "RBRACE") {
      break;
    }
    if (head.type !== "CASE") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected 'case'",
          position: head.position,
          hint: "each arm starts with 'case pattern => expression;'",
        },
      };
    }
    const caseToken = head;
    advance(cursor);
    const pattern = parseMatchPattern(cursor);
    if (!pattern.ok) {
      return pattern;
    }
    const arrow = peek(cursor);
    if (arrow.type !== "ARROW") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected '=>' after the pattern",
          position: arrow.position,
          hint: "separate the pattern from its body with '=>': 'case pattern => expression;'",
        },
      };
    }
    advance(cursor);
    const body = parseOr(cursor, null);
    if (!body.ok) {
      return body;
    }
    const semicolon = peek(cursor);
    if (semicolon.type !== "SEMICOLON") {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: "expected ';' after the case body",
          position: semicolon.position,
          hint: "end every case body with ';'",
        },
      };
    }
    advance(cursor);
    cases.push({
      pattern: pattern.value,
      body: body.value,
      position: caseToken.position,
    });
  }
  const end = peek(cursor);
  if (end.type !== "RBRACE") {
    return {
      ok: false,
      error: {
        kind: "parse",
        message: "expected '}'",
        position: end.position,
        hint: "close the case list with '}'",
      },
    };
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "match",
      subject: subject.value,
      cases,
      position: matchToken.position,
    },
  };
}

/**
 * Parses a match pattern: an integer literal, a boolean literal, or `_`.
 *
 * @param cursor - The shared token cursor, positioned at the pattern's first token.
 * @returns The parsed pattern, or a parse diagnostic.
 * @purpose Accepts the three pattern forms a match case allows.
 */
function parseMatchPattern(cursor: Cursor): Result<MatchPattern, TuffError> {
  const token = peek(cursor);
  if (token.type === "INT") {
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "int",
        value: Number(tokenValue(token)),
        position: token.position,
      },
    };
  }
  if (token.type === "TRUE" || token.type === "FALSE") {
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "bool",
        value: token.type === "TRUE",
        position: token.position,
      },
    };
  }
  if (token.type === "WILDCARD") {
    advance(cursor);
    return {
      ok: true,
      value: { kind: "wildcard", position: token.position },
    };
  }
  return {
    ok: false,
    error: {
      kind: "parse",
      message: "expected a pattern",
      position: token.position,
      hint: "a pattern is an integer literal, a boolean literal, or '_'",
    },
  };
}

/**
 * Describes a token for error messages.
 *
 * @param token - The token to describe.
 * @returns A human-readable name for the token.
 * @purpose Produces stable wording for diagnostics about unexpected tokens.
 */
function describeToken(token: Token): string {
  switch (token.type) {
    case "INT":
      return `integer literal ${JSON.stringify(token.value)}`;
    case "IDENT":
      return `variable ${JSON.stringify(token.value)}`;
    case "LET":
      return "'let'";
    case "MUT":
      return "'mut'";
    case "IF":
      return "'if'";
    case "ELSE":
      return "'else'";
    case "WHILE":
      return "'while'";
    case "MATCH":
      return "'match'";
    case "CASE":
      return "'case'";
    case "WILDCARD":
      return "'_'";
    case "ARROW":
      return "'=>'";
    case "TRUE":
      return "'true'";
    case "FALSE":
      return "'false'";
    case "PLUS":
      return "'+'";
    case "MINUS":
      return "'-'";
    case "MULTIPLY":
      return "'*'";
    case "DIVIDE":
      return "'/'";
    case "PLUS_EQ":
      return "'+='";
    case "MINUS_EQ":
      return "'-='";
    case "MULTIPLY_EQ":
      return "'*='";
    case "DIVIDE_EQ":
      return "'/='";
    case "LOGICAL_OR":
      return "'||'";
    case "LOGICAL_AND":
      return "'&&'";
    case "NOT":
      return "'!'";
    case "LT":
      return "'<'";
    case "LTE":
      return "'<='";
    case "GT":
      return "'>'";
    case "GTE":
      return "'>='";
    case "EQEQ":
      return "'=='";
    case "NEQ":
      return "'!='";
    case "EQ":
      return "'='";
    case "SEMICOLON":
      return "';'";
    case "LPAREN":
      return "'('";
    case "RPAREN":
      return "')'";
    case "LBRACE":
      return "'{'";
    case "RBRACE":
      return "'}'";
    case "EOF":
      return "end of input";
  }
}
