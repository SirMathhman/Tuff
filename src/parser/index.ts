import type { Block, Expression, Program, Statement } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Token } from "../lexer.ts";
import type { Result } from "../result.ts";
import {
  advance,
  describeToken,
  peek,
  parseFactor,
  type Cursor,
  type ExprRule,
} from "./factor.ts";
import {
  parseAdditive,
  parseAnd,
  parseNot,
  parseOr,
  parsePostfix,
  parseRelational,
  parseTerm,
} from "./expressions.ts";
import {
  parseIfExpression,
  parseMatchExpression,
  parseStatement,
} from "./statements.ts";

/**
 * Parses a token stream into a Tuff program.
 *
 * @param tokens - The token stream produced by {@link lex}.
 * @returns The parsed program on success, or a parse diagnostic on the first grammar violation.
 * @purpose Builds the AST for `program := stmt* expr?`, `stmt := 'let' ['mut'] IDENT [':' ('Int' | 'Bool')] '=' expr ';' | IDENT ('=' | '+=' | '-=' | '*=' | '/=') expr ';' | block-stmt | 'if' '(' expr ')' stmt-form | 'while' '(' expr ')' (block | stmt) | 'fn' IDENT '(' [param (',' param)*] ')' ':' TypeName '=>' expr ';'`, `param := IDENT ':' TypeName`, `expression := or ('||' or)*`, `or := and ('&&' and)*`, `and := relational`, `relational := not (('<' | '<=' | '>' | '>=' | '==' | '!=') not | 'is' ('Int' | 'Bool' ('|' ('Int' | 'Bool'))*))`, `not := '!' not | additive`, `additive := term (('+' | '-') term)*`, `term := postfix (('*' | '/') postfix)*`, `postfix := factor ('[' expression ']' | IDENT '(' [expression (',' expression)*] ')')*`, `factor := INT | TRUE | FALSE | IDENT ('=' expression)? | '-' factor | 'if' '(' expression ')' expression ['else' expression] | 'match' '(' expression ')' '{' case+ '}' | '(' expression ')' | '[' expression (',' expression)* ']' | block`, `case := 'case' (INT | TRUE | FALSE | '_') '=>' expression ';'`, `block := '{' stmt* expr? '}'`; a block is a statement when its body ends in `;}` (nothing between the final `;` and the closing `}`), otherwise it is an expression.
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
 * Parses a sequence of statements followed by an optional trailing expression.
 *
 * Declared as a function declaration so the wiring below can reference it
 * before its definition line; it is only ever called at runtime, after the
 * wiring has initialized.
 *
 * @param cursor - The shared token cursor.
 * @returns The parsed program shape, or a parse diagnostic.
 * @purpose Handles both top-level source and the body of a `{ }` block.
 */
function parseProgram(cursor: Cursor): Result<Program, TuffError> {
  const statements: Statement[] = [];
  while (true) {
    const statement = parseStatementFn(cursor);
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
    const expression = parseOrFn(cursor, null);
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

// The grammar rules are mutually recursive: expressions reach down to factors,
// factors reach back up to the top-level expression rule, and statements reach
// both. Each rule therefore receives the rules it needs as parameters instead
// of importing them, and this wiring closes the loops. Every wrapper is only
// ever called at runtime, after all of them have initialized.

const parseFactorFn: ExprRule = (cursor, precedingOp) =>
  parseFactor(
    cursor,
    precedingOp,
    parseOrFn,
    parseIfFn,
    parseMatchFn,
    parseBlock,
  );

const parsePostfixFn: ExprRule = (cursor, precedingOp) =>
  parsePostfix(cursor, precedingOp, parseFactorFn, parseOrFn);

const parseTermFn: ExprRule = (cursor, precedingOp) =>
  parseTerm(cursor, precedingOp, parsePostfixFn);

const parseAdditiveFn: ExprRule = (cursor, precedingOp) =>
  parseAdditive(cursor, precedingOp, parseTermFn);

const parseNotFn: ExprRule = (cursor, precedingOp) =>
  parseNot(cursor, precedingOp, parseAdditiveFn);

const parseRelationalFn: ExprRule = (cursor, precedingOp) =>
  parseRelational(cursor, precedingOp, parseNotFn);

const parseAndFn: ExprRule = (cursor, precedingOp) =>
  parseAnd(cursor, precedingOp, parseRelationalFn);

const parseOrFn: ExprRule = (cursor, precedingOp) =>
  parseOr(cursor, precedingOp, parseAndFn);

const parseStatementFn = (
  cursor: Cursor,
): Result<Statement | null, TuffError> =>
  parseStatement(cursor, parseOrFn, parseBlock);

const parseIfFn = (
  cursor: Cursor,
  allowMissingElse: boolean,
): Result<Expression, TuffError> =>
  parseIfExpression(cursor, allowMissingElse, parseOrFn);

const parseMatchFn = (cursor: Cursor): Result<Expression, TuffError> =>
  parseMatchExpression(cursor, parseOrFn);
