import type { ArrayNode, Expr, LoopBody, MatchCase, ValueBlock } from "./ast.ts";
import type { ProjectError } from "./errors.ts";
import { checkedInteger, SUFFIXED_INTEGER, suffixedInteger, type Operand } from "./operations.ts";
import { advance, MAX_DEPTH, pairBrackets, type Parser, peek } from "./parseState.ts";
import { indexOperand, statementList, valueBody } from "./parseStatements.ts";
import { err, ok, type Result } from "./result.ts";
import { describeToken, isIdentifier } from "./tokenize.ts";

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

// Factor nesting beyond this is reported as an error instead of exhausting the call stack.
const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// Explicit parser state. The grammar rules are mutually recursive and all live in this module.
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
      what: `unexpected token ${JSON.stringify(trailing)} after the end of the expression`,
      where: "parse.ts: parseProgram",
      why: "The source must be one complete expression, so a token after it has no meaning.",
      how: "Remove the extra token or join it to the expression with an operator.",
    });
  }
  return ok(program);
}

// The error for a value that is expected where the source has ended.
const unexpectedEnd = (): ProjectError => ({
  what: "unexpected end of source",
  where: "parse.ts: factor",
  why: "The expression is incomplete: a value was expected after the last operator or opening bracket.",
  how: "Add an integer, a variable, '(' or '{' where the expression stops, or remove the trailing operator.",
});
// An integer literal: digits, optionally followed by a suffix such as 'U8' or 'I64' that limits its range.
function integerLiteral(token: string): Result<Operand, ProjectError> {
  const suffixed = SUFFIXED_INTEGER.exec(token);
  if (suffixed === null) return checkedInteger(Number(token));
  return suffixedInteger(suffixed[1] ?? "", suffixed[2] ?? "", false);
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
// Parses 'let [mut] NAME = (reference | arrayLiteral | expr);' and records the name in the current block.
// Parses '&NAME' or '&mut NAME', which must be the whole value of a let binding.
// Parses 'break expr;' or, in a while, 'break;'.
// Parses '{ statements }' in a fresh block, with an optional ';' after it. The block has no value.
// Nested block statements count toward MAX_DEPTH, as factors do.
// Parses 'if (condition) statement [else statement]'. A statement has no value, so 'else' is optional here.
// Parses 'while (condition) statement'. The body is one statement, and a bare 'break;' may end it.
// One statement as the body of an if or while, in its own block.
// Parses 'NAME indexes? = value;' or '*NAME = expr;'. The value is an expression, or an array literal.
// Parses '[expr]' after the name of an assignment target or an indexed read, returning the index.
// Consumes the ';' that ends a binding or assignment of the given name.
// Parses '[element, ...]'. An element is an expression or a nested array literal.
// Nested arrays count toward MAX_DEPTH, as factors do.
function arrayLiteral(p: Parser): Result<ArrayNode, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parse.ts: arrayLiteral",
      why: "Each nested array adds one level, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of arrays, brackets and blocks.",
    });
  }
  advance(p);
  p.depth++;
  const elements = arrayElements(p);
  p.depth--;
  return elements;
}

function arrayElements(p: Parser): Result<ArrayNode, ProjectError> {
  const elements: (ArrayNode | Expr)[] = [];
  if (peek(p) === "]") {
    advance(p);
    return ok({ kind: "array", elements });
  }
  while (true) {
    const element: Result<ArrayNode | Expr, ProjectError> = peek(p) === "[" ? arrayLiteral(p) : expr(p);
    if (!element.ok) return element;
    elements.push(element.value);
    const separator = advance(p);
    if (separator === "]") return ok({ kind: "array", elements });
    if (separator !== ",") {
      return err({
        what: `expected ',' or ']' in an array, found ${describeToken(separator)}`,
        where: "parse.ts: arrayElements",
        why: "Elements of an array are separated by ',' and the array ends with ']', so the list is unambiguous.",
        how: "Add ',' between elements or ']' after the last one.",
      });
    }
  }
}

// Parses '{ statements }' as a block expression, in a fresh block; the value is its final expression.
function blockExpression(p: Parser): Result<Expr, ProjectError> {
  const outer = p.declared;
  p.declared = new Set();
  const body = valueBody(p);
  p.declared = outer;
  if (!body.ok) return body;
  const closing = advance(p);
  if (closing !== "}") {
    return err({
      what: `missing '}' to close '{', found ${describeToken(closing)}`,
      where: "parse.ts: blockExpression",
      why: "Every '{' must be matched by a '}' so the block's scope and final expression are unambiguous.",
      how: "Add '}' after the block's final expression.",
    });
  }
  return ok({ kind: "block", block: body.value });
}

// Parses 'expr', the lowest precedence: '||' of conjunctions.
function expr(p: Parser): Result<Expr, ProjectError> {
  let left = conjunction(p);
  while (left.ok && peek(p) === "||") {
    advance(p);
    const right = conjunction(p);
    if (!right.ok) return right;
    const node: Expr = { kind: "logical", operator: "||", left: left.value, right: right.value };
    left = ok(node);
  }
  return left;
}

function conjunction(p: Parser): Result<Expr, ProjectError> {
  let left = comparison(p);
  while (left.ok && peek(p) === "&&") {
    advance(p);
    const right = comparison(p);
    if (!right.ok) return right;
    const node: Expr = { kind: "logical", operator: "&&", left: left.value, right: right.value };
    left = ok(node);
  }
  return left;
}

// Comparisons do not chain: 'a < b < c' is a syntax error, because the second '<' is not expected.
function comparison(p: Parser): Result<Expr, ProjectError> {
  const left = sum(p);
  const operator = peek(p);
  if (!left.ok || operator === undefined || !COMPARISON_OPERATORS.has(operator)) return left;
  advance(p);
  const right = sum(p);
  if (!right.ok) return right;
  return ok({ kind: "binary", operator, left: left.value, right: right.value });
}

function sum(p: Parser): Result<Expr, ProjectError> {
  let left = term(p);
  while (left.ok && (peek(p) === "+" || peek(p) === "-")) {
    const operator = advance(p) ?? "";
    const right = term(p);
    if (!right.ok) return right;
    const node: Expr = { kind: "binary", operator, left: left.value, right: right.value };
    left = ok(node);
  }
  return left;
}

function term(p: Parser): Result<Expr, ProjectError> {
  let left = factor(p);
  while (left.ok && (peek(p) === "*" || peek(p) === "/" || peek(p) === "%")) {
    const operator = advance(p) ?? "";
    const right = factor(p);
    if (!right.ok) return right;
    const node: Expr = { kind: "binary", operator, left: left.value, right: right.value };
    left = ok(node);
  }
  return left;
}

// Every nested factor (brackets, blocks, negations) counts toward MAX_DEPTH.
function factor(p: Parser): Result<Expr, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parse.ts: factor",
      why: "Each '(', '{' or '-' nests one level deeper, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of brackets, blocks and negations.",
    });
  }
  p.depth++;
  const result = factorBody(p);
  p.depth--;
  return result;
}

function factorBody(p: Parser): Result<Expr, ProjectError> {
  const token = advance(p);
  if (token === undefined) return err(unexpectedEnd());
  // A minus directly before a suffixed literal is part of it, so its range check covers the sign: '-128I8' is valid.
  const next = peek(p);
  if (token === "-" && next !== undefined && SUFFIXED_INTEGER.test(next)) {
    advance(p);
    const suffixed = SUFFIXED_INTEGER.exec(next);
    const literal = suffixedInteger(suffixed?.[1] ?? "", suffixed?.[2] ?? "", true);
    if (!literal.ok) return literal;
    return ok({ kind: "literal", value: literal.value });
  }
  if (token === "-" || token === "!") {
    const operand = factor(p);
    if (!operand.ok) return operand;
    return ok({ kind: "unary", operator: token, operand: operand.value });
  }
  if (token === "*") {
    const name = advance(p);
    if (name === undefined || !isIdentifier(name)) {
      return err({
        what: `expected a reference variable after '*', found ${describeToken(name)}`,
        where: "parse.ts: factor",
        why: "'*' reads the value a reference points at, so it must be followed by the name of a reference variable.",
        how: "Write '*' directly before a reference variable, e.g. *y.",
      });
    }
    return ok({ kind: "dereference", name });
  }
  if (token === "(") {
    const inner = expr(p);
    if (!inner.ok) return inner;
    const closing = advance(p);
    if (closing !== ")") {
      return err({
        what: `missing ')' to close '(', found ${describeToken(closing)}`,
        where: "parse.ts: factor",
        why: "Every '(' must be matched by a ')' so the grouping of the expression is unambiguous.",
        how: "Add ')' after the expression inside the parentheses.",
      });
    }
    return inner;
  }
  if (token === "{") return blockExpression(p);
  if (token === "true" || token === "false") return ok({ kind: "literal", value: token === "true" });
  if (token === "if") return ifExpression(p);
  if (token === "loop") return loopExpression(p);
  if (token === "match") return matchExpression(p);
  if (/^\d+$/.test(token) || SUFFIXED_INTEGER.test(token)) {
    const literal = integerLiteral(token);
    if (!literal.ok) return literal;
    return ok({ kind: "literal", value: literal.value });
  }
  if (isIdentifier(token)) return peek(p) === "[" ? indexExpression(p, token) : ok({ kind: "variable", name: token });
  if (token === "[") {
    return err({
      what: "an array literal cannot be used as a value here",
      where: "parse.ts: factor",
      why: "An array is created only as the value of a 'let' binding or an assignment, and its elements are read with an index.",
      how: "Bind the array with let, e.g. let a = [1, 2];, and read an element with a[0].",
    });
  }
  return err({
    what: `unexpected token ${JSON.stringify(token)}`,
    where: "parse.ts: factor",
    why: "A value (an integer, a boolean, a variable, '-', '(' or '{') must appear here, and this token cannot start a value.",
    how: "Replace the token with an integer, 'true', 'false', a declared variable, or a grouped expression.",
  });
}

// Parses one or more indexes after a variable name, e.g. m[1][0].
function indexExpression(p: Parser, name: string): Result<Expr, ProjectError> {
  const indexes: Expr[] = [];
  while (peek(p) === "[") {
    const index = indexOperand(p, name);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  return ok({ kind: "index", name, indexes });
}

// Parses '(condition) then-expr else else-expr' after the 'if' keyword.
function ifExpression(p: Parser): Result<Expr, ProjectError> {
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'if', found ${describeToken(opening)}`,
      where: "parse.ts: ifExpression",
      why: "The condition of an if expression is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'if (' followed by a boolean condition and ')'.",
    });
  }
  const condition = expr(p);
  if (!condition.ok) return condition;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the condition of 'if', found ${describeToken(closing)}`,
      where: "parse.ts: ifExpression",
      why: "The condition is written in parentheses, so it must be closed before the branch begins.",
      how: "Add ')' after the condition.",
    });
  }
  const thenBranch = expr(p);
  if (!thenBranch.ok) return thenBranch;
  const elseKeyword = advance(p);
  if (elseKeyword !== "else") {
    return err({
      what: `expected 'else' after the branch of 'if', found ${describeToken(elseKeyword)}`,
      where: "parse.ts: ifExpression",
      why: "An if expression must produce a value whichever way the condition goes, so it needs an else branch.",
      how: "Add 'else' followed by the expression for the false case.",
    });
  }
  const elseBranch = expr(p);
  if (!elseBranch.ok) return elseBranch;
  return ok({ kind: "if", condition: condition.value, then: thenBranch.value, otherwise: elseBranch.value });
}

// A case pattern: an integer or boolean value, or '_' which matches any value.
type Pattern = Operand | "_";

function pattern(p: Parser): Result<Pattern, ProjectError> {
  const token = advance(p);
  if (token === "_") return ok("_");
  if (token === "true" || token === "false") return ok(token === "true");
  if (token !== undefined && (/^\d+$/.test(token) || SUFFIXED_INTEGER.test(token))) return integerLiteral(token);
  return err({
    what: `expected a pattern after 'case', found ${describeToken(token)}`,
    where: "parse.ts: pattern",
    why: "A case compares the scrutinee with a value, so its pattern must be an integer, 'true', 'false', or '_' to match any value.",
    how: "Write an integer, true, false or _ after 'case'.",
  });
}

// Parses '(scrutinee) { case pattern => expr; ... }' after the 'match' keyword.
function matchExpression(p: Parser): Result<Expr, ProjectError> {
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'match', found ${describeToken(opening)}`,
      where: "parse.ts: matchExpression",
      why: "The value matched on is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'match (' followed by the value and ')'.",
    });
  }
  const subject = expr(p);
  if (!subject.ok) return subject;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the value of 'match', found ${describeToken(closing)}`,
      where: "parse.ts: matchExpression",
      why: "The value is written in parentheses, so it must be closed before the cases begin.",
      how: "Add ')' after the value.",
    });
  }
  const openingBrace = advance(p);
  if (openingBrace !== "{") {
    return err({
      what: `expected '{' after the value of 'match', found ${describeToken(openingBrace)}`,
      where: "parse.ts: matchExpression",
      why: "The cases of a match are a braced block, so where they begin and end is unambiguous.",
      how: "Write '{' followed by the cases and '}'.",
    });
  }
  const cases: MatchCase[] = [];
  while (peek(p) !== "}") {
    const caseKeyword = advance(p);
    if (caseKeyword !== "case") {
      return err({
        what: `expected 'case' or '}' in 'match', found ${describeToken(caseKeyword)}`,
        where: "parse.ts: matchExpression",
        why: "Each case of a match starts with the keyword 'case', and the cases end at '}'.",
        how: "Write 'case pattern => value;' for each case, then close the match with '}'.",
      });
    }
    const label = pattern(p);
    if (!label.ok) return label;
    const arrow = advance(p);
    if (arrow !== "=>") {
      return err({
        what: `expected '=>' after the pattern of 'case', found ${describeToken(arrow)}`,
        where: "parse.ts: matchExpression",
        why: "The pattern is separated from its value by '=>', so the value is unambiguous.",
        how: "Write '=>' between the pattern and the value.",
      });
    }
    const body = expr(p);
    if (!body.ok) return body;
    cases.push({ pattern: label.value, body: body.value });
    const semicolon = advance(p);
    if (semicolon !== ";") {
      return err({
        what: `missing ';' after the value of 'case', found ${describeToken(semicolon)}`,
        where: "parse.ts: matchExpression",
        why: "Each case ends with ';' so the value of one case is separated from the next case.",
        how: "Add ';' after the value of the case.",
      });
    }
  }
  advance(p);
  return ok({ kind: "match", subject: subject.value, cases });
}

// Parses 'loop { body }'.
function loopExpression(p: Parser): Result<Expr, ProjectError> {
  const opening = advance(p);
  if (opening !== "{") {
    return err({
      what: `expected '{' after 'loop', found ${describeToken(opening)}`,
      where: "parse.ts: loopExpression",
      why: "The body of a loop is a braced block, so where it begins and ends is unambiguous.",
      how: "Write 'loop {' followed by the body and '}'.",
    });
  }
  const outerLoop = p.loop;
  p.loop = "loop";
  const body = loopBody(p);
  p.loop = outerLoop;
  if (!body.ok) return body;
  return ok({ kind: "loop", body: body.value });
}

// The statements of a loop body and an optional final expression, then the closing '}'.
function loopBody(p: Parser): Result<LoopBody, ProjectError> {
  const outer = p.declared;
  p.declared = new Set();
  const list = statementList(p);
  if (!list.ok) {
    p.declared = outer;
    return list;
  }
  let trailing: Expr | undefined;
  if (peek(p) !== "}") {
    const value = expr(p);
    if (!value.ok) {
      p.declared = outer;
      return value;
    }
    trailing = value.value;
  }
  p.declared = outer;
  const closing = advance(p);
  if (closing !== "}") {
    return err({
      what: `missing '}' to close the body of 'loop', found ${describeToken(closing)}`,
      where: "parse.ts: loopBody",
      why: "Every '{' must be matched by a '}' so the body of the loop is unambiguous.",
      how: "Add '}' after the body.",
    });
  }
  return ok({ statements: list.value, trailing });
}

// ---- lookahead and bracket pairing ----

// True when the body of the block opened at 'open' ends in ';', or ends in a nested block statement.
// The nested case is followed iteratively, and stops after MAX_DEPTH levels.
// Where each bracket opens and closes, computed once per parse so lookahead never rescans the source.
// A bracket with no partner is absent from the maps.
// True when the next tokens begin a statement.
// True when a statement begins at 'index': 'let', 'break' or 'while', a block whose body ends in a statement,
// an if whose then-branch is a statement, or an assignment target: an identifier (optionally after '*'),
// followed by any indexes and then '='. An expression never contains '=', so this lookahead is unambiguous.
// 'nesting' bounds the if lookahead.
