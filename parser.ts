import type { Expression } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Token } from "./lexer.ts";
import type { Result } from "./result.ts";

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
 * Maps an opening grouping delimiter to its matching closer.
 *
 * @purpose Lets the parser accept either `( )` or `{ }` as grouping delimiters.
 */
const CLOSING_DELIMITER: Record<"LPAREN" | "LBRACE", "RPAREN" | "RBRACE"> = {
  LPAREN: "RPAREN",
  LBRACE: "RBRACE",
};

/**
 * Parses a token stream into a Tuff expression.
 *
 * @param tokens - The token stream produced by {@link lex}.
 * @returns The parsed expression on success, or a parse diagnostic on the first grammar violation.
 * @purpose Builds the AST for `expression := term (('+' | '-') term)*`, `term := factor (('*' | '/') factor)*`, `factor := INT | '(' expression ')' | '{' expression '}'`, threading the preceding operator for diagnostics.
 */
export function parse(tokens: Token[]): Result<Expression, TuffError> {
  const cursor: Cursor = { tokens, index: 0 };
  const expression = parseExpression(cursor, null);
  if (!expression.ok) {
    return expression;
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
  return { ok: true, value: expression.value };
}

/**
 * Parses an additive expression: `term (('+' | '-') term)*`, left-associative.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this expression, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Combines multiplicative terms with `+` and `-` at the lowest precedence level.
 */
function parseExpression(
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
      value: { kind: "binop", op, left: left.value, right: right.value, position: opToken.position },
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
function parseTerm(cursor: Cursor, precedingOp: "+" | "-" | "*" | "/" | null): Result<Expression, TuffError> {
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
      value: { kind: "binop", op, left: left.value, right: right.value, position: opToken.position },
    };
  }
  return left;
}

/**
 * Parses a factor: an integer literal or a grouped expression.
 *
 * @param cursor - The shared token cursor.
 * @param precedingOp - The operator immediately before this factor, for error messages.
 * @returns The parsed expression, or a parse diagnostic.
 * @purpose Handles the atomic units of the grammar: literals and grouped sub-expressions.
 */
function parseFactor(cursor: Cursor, precedingOp: "+" | "-" | "*" | "/" | null): Result<Expression, TuffError> {
  const token = peek(cursor);
  if (token.type === "INT") {
    advance(cursor);
    return { ok: true, value: { kind: "int", value: Number(token.value) } };
  }
  if (token.type === "MINUS") {
    advance(cursor);
    const operand = parseFactor(cursor, null);
    if (!operand.ok) {
      return operand;
    }
    return {
      ok: true,
      value: { kind: "unary", op: "-", operand: operand.value, position: token.position },
    };
  }
  if (token.type === "LPAREN" || token.type === "LBRACE") {
    const closer = CLOSING_DELIMITER[token.type];
    advance(cursor);
    const inner = parseExpression(cursor, null);
    if (!inner.ok) {
      return inner;
    }
    const close = peek(cursor);
    if (close.type !== closer) {
      return {
        ok: false,
        error: {
          kind: "parse",
          message: `expected ${describeToken({ type: closer, position: 0 })}`,
          position: close.position,
          hint: "add a matching closing delimiter after the grouped expression",
        },
      };
    }
    advance(cursor);
    return { ok: true, value: inner.value };
  }
  const message =
    precedingOp !== null
      ? `expected an integer literal after '${precedingOp}'`
      : token.type === "EOF"
        ? "expected an integer literal"
        : `unexpected ${describeToken(token)}`;
  return {
    ok: false,
    error: {
      kind: "parse",
      message,
      position: token.position,
      hint: "close the expression with an integer literal or a parenthesized group",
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
    case "PLUS":
      return "'+'";
    case "MINUS":
      return "'-'";
    case "MULTIPLY":
      return "'*'";
    case "DIVIDE":
      return "'/'";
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
