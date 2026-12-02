import type { Expr, ValueBlock } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { arrayLiteral, expr, unexpectedEnd } from "./parseExpressions";
import { pairBrackets, type Parser, peek } from "./parseState";
import { statementList } from "./parseStatements";
import { err, ok, type Result } from "../shared/result";

// Grammar (tokens are those of tokenize.ts: integers, identifiers, keywords and symbols):
//   expr        := conjunction ('||' conjunction)*
//   conjunction := comparison ('&&' comparison)*
//   comparison  := sum (('<' | '<=' | '>' | '>=' | '==' | '!=') sum)?
//   sum         := term (('+' | '-') term)*
//   term        := factor (('*' | '/' | '%') factor)*
//   factor := '-' factor | '!' factor | '*' IDENT | '(' expr ')' | block | IDENT | IDENT index+ | INTEGER | SUFFIXED | '-' SUFFIXED | 'true' | 'false'
//           | 'if' '(' expr ')' expr 'else' expr | 'loop' loopBody | 'match' matchBody
//   matchBody := '(' expr ')' '{' ('case' pattern '=>' expr ';')* '}'
//   pattern   := INTEGER | 'true' | 'false' | '_'   ('_' matches any value)
//   block  := '{' statements '}'
//   loopBody   := '{' (binding | assignment | break | blockStatement | ifStatement)* expr? '}'
//   statements := (binding | assignment | break | blockStatement | ifStatement | whileStatement)* expr
//   whileStatement := 'while' '(' expr ')' statement   (a statement, with no value)
//   blockStatement := '{' statements '}' ';'?   (only when the body ends in ';' or a nested block statement)
//   ifStatement    := 'if' '(' expr ')' statement ('else' statement)?   (only when the then-branch is a statement)
//   break      := 'break' expr ';'
//   binding    := 'let' 'mut'? IDENT '=' (reference | arrayLiteral | expr) ';'
//   reference  := '&' 'mut'? IDENT
//   assignment := '*'? IDENT ('[' expr ']')* '=' (arrayLiteral | expr) ';'   ('*' takes no indexes)
//   arrayLiteral := '[' (element (',' element)*)? ']'   element := arrayLiteral | expr
//   program := statements
//
// This module only builds the tree in ast.ts. It reports syntax errors and the checks that need no values:
// where 'break' may stand and what it carries, a name bound twice in one block, and literal range.
// Kinds, bindings, array shapes and the other value checks are made by evaluate.ts.

// Parses a token list as a program: statements, then one final expression.
export function parseProgram(tokens: readonly string[]): Result<ValueBlock, ProjectError> {
  const parser: Parser = {
    tokens,
    brackets: pairBrackets(tokens),
    position: 0,
    depth: 0,
    declared: new Set(),
    loop: undefined,
    rules: { expr, arrayLiteral },
  };
  const list = statementList(parser);
  if (!list.ok) return list;
  let result: Expr;
  if (peek(parser) === undefined) {
    // A program that ends after its statements has no final expression. The error is kept in the tree and
    // raised after the statements run, so an error in those statements is reported first.
    result = { kind: "missing", error: unexpectedEnd() };
  } else {
    const last = expr(parser);
    if (!last.ok) return last;
    result = last.value;
  }
  const program: ValueBlock = { statements: list.value, result };
  const trailing = peek(parser);
  if (trailing !== undefined) {
    return err({
      code: "syntax",
      what: `unexpected token ${JSON.stringify(trailing)} after the end of the expression`,
      where: "parse.ts: parseProgram",
      why: "The source must be one complete expression, so a token after it has no meaning.",
      how: "Remove the extra token or join it to the expression with an operator.",
    });
  }
  return ok(program);
}
