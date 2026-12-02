import type { ArrayNode, Expr, LoopBody, MatchCase, ReferenceNode, Stmt, ValueBlock } from "./ast.ts";
import type { ProjectError } from "./errors.ts";
import { checkedInteger, type Operand } from "./operations.ts";
import { err, ok, type Result } from "./result.ts";
import { describeToken, isIdentifier } from "./tokenize.ts";

// Grammar (tokens are those of tokenize.ts: integers, identifiers, keywords and symbols):
//   expr        := conjunction ('||' conjunction)*
//   conjunction := comparison ('&&' comparison)*
//   comparison  := sum (('<' | '<=' | '>' | '>=' | '==' | '!=') sum)?
//   sum         := term (('+' | '-') term)*
//   term        := factor (('*' | '/' | '%') factor)*
//   factor := '-' factor | '!' factor | '*' IDENT | '(' expr ')' | block | IDENT | IDENT index+ | INTEGER | INTEGER 'U8' | 'true' | 'false'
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
const MAX_DEPTH = 256;

const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// Explicit parser state. The grammar rules are mutually recursive and all live in this module.
type Parser = {
  readonly tokens: readonly string[];
  readonly brackets: BracketPairs;
  position: number;
  depth: number;
  // The names bound so far in the block being parsed, so a second binding of one name in a block is an error.
  declared: Set<string>;
  // The kind of the innermost loop being parsed, or undefined outside every loop.
  loop: "loop" | "while" | undefined;
};

// Parses a token list as a program: statements, then one final expression.
export function parseProgram(tokens: readonly string[]): Result<ValueBlock, ProjectError> {
  const parser: Parser = { tokens, brackets: pairBrackets(tokens), position: 0, depth: 0, declared: new Set(), loop: undefined };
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

const peek = (p: Parser): string | undefined => p.tokens[p.position];
const advance = (p: Parser): string | undefined => p.tokens[p.position++];

// An integer literal: digits, optionally followed by the 'U8' suffix, which limits the value to 0..255.
function integerLiteral(token: string): Result<Operand, ProjectError> {
  if (!token.endsWith("U8")) return checkedInteger(Number(token));
  const value = Number(token.slice(0, -2));
  if (value <= 255) return ok(value);
  return err({
    what: `integer ${value} does not fit in U8`,
    where: "parse.ts: integerLiteral",
    why: "A U8 literal must be between 0 and 255, so a larger value cannot be stored in one byte.",
    how: "Use a value from 0 to 255 before the U8 suffix, or drop the suffix.",
  });
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
function valueBody(p: Parser): Result<ValueBlock, ProjectError> {
  const list = statementList(p);
  if (!list.ok) return list;
  const result = expr(p);
  if (!result.ok) return result;
  return ok({ statements: list.value, result: result.value });
}

// Zero or more statements.
function statementList(p: Parser): Result<Stmt[], ProjectError> {
  const statements: Stmt[] = [];
  while (startsStatement(p)) {
    const result = statement(p);
    if (!result.ok) return result;
    statements.push(result.value);
  }
  return ok(statements);
}

// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
function statement(p: Parser): Result<Stmt, ProjectError> {
  const next = peek(p);
  if (next === "let") return binding(p);
  if (next === "break") return breakStatement(p);
  if (next === "{") return blockStatement(p);
  if (next === "if") return ifStatement(p);
  if (next === "while") return whileStatement(p);
  return assignment(p);
}

// Parses 'let [mut] NAME = (reference | arrayLiteral | expr);' and records the name in the current block.
function binding(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      what: `expected a variable name after 'let', found ${describeToken(name)}`,
      where: "parse.ts: binding",
      why: "A 'let' binding must introduce a name that is an identifier and is not a keyword.",
      how: "Write 'let' followed by a name such as x, e.g. let x = 2;.",
    });
  }
  const equals = advance(p);
  if (equals !== "=") {
    return err({
      what: `expected '=' after 'let ${name}', found ${describeToken(equals)}`,
      where: "parse.ts: binding",
      why: "A binding assigns its value with '=' placed directly after the name.",
      how: `Write 'let ${name} = <expression>;'.`,
    });
  }
  const init: Result<ArrayNode | ReferenceNode | Expr, ProjectError> =
    peek(p) === "&" ? reference(p) : peek(p) === "[" ? arrayLiteral(p) : expr(p);
  if (!init.ok) return init;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  if (p.declared.has(name)) {
    return err({
      what: `variable ${JSON.stringify(name)} is already declared in this block`,
      where: "parse.ts: binding",
      why: "Each name may be bound only once per block, so a second binding of the same name is ambiguous.",
      how: "Rename one of the bindings or remove the duplicate; an inner block may shadow the name instead.",
    });
  }
  p.declared.add(name);
  return ok({ kind: "let", name, mutable, init: init.value });
}

// Parses '&NAME' or '&mut NAME', which must be the whole value of a let binding.
function reference(p: Parser): Result<ReferenceNode, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      what: `expected a variable name after '&', found ${describeToken(name)}`,
      where: "parse.ts: reference",
      why: "A reference points at a named variable, so '&' must be followed by that variable's name.",
      how: "Write '&' directly before a variable, e.g. let y = &x;.",
    });
  }
  return ok({ kind: "reference", name, mutable });
}

// Parses 'break expr;' or, in a while, 'break;'.
function breakStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const frame = p.loop;
  if (frame === undefined) {
    return err({
      what: "'break' outside of a loop",
      where: "parse.ts: breakStatement",
      why: "'break' ends the innermost loop, so it has no meaning where no loop is running.",
      how: "Move the 'break' into the body of a 'loop' or 'while', or remove it.",
    });
  }
  if (frame === "while") {
    if (peek(p) !== ";") {
      return err({
        what: "'break' has a value inside 'while'",
        where: "parse.ts: breakStatement",
        why: "A while loop has no value, so a break inside it can only end the loop without one.",
        how: "Write 'break;' to end the while, or move the value into a 'loop'.",
      });
    }
    const ended = endStatement(p, "break");
    if (!ended.ok) return ended;
    return ok({ kind: "break", value: undefined });
  }
  if (peek(p) === ";") {
    return err({
      what: "'break' has no value",
      where: "parse.ts: breakStatement",
      why: "The value of a loop is the value of its break, so a break must carry one.",
      how: "Write 'break <value>;' with the value the loop should produce.",
    });
  }
  const value = expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, "break");
  if (!ended.ok) return ended;
  return ok({ kind: "break", value: value.value });
}

// Parses '{ statements }' in a fresh block, with an optional ';' after it. The block has no value.
// Nested block statements count toward MAX_DEPTH, as factors do.
function blockStatement(p: Parser): Result<Stmt, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parse.ts: blockStatement",
      why: "Each nested block adds one level, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of blocks, brackets and negations.",
    });
  }
  advance(p);
  p.depth++;
  const outer = p.declared;
  p.declared = new Set();
  const list = statementList(p);
  p.declared = outer;
  p.depth--;
  if (!list.ok) return list;
  if (peek(p) !== "}") {
    return err({
      what: `expected a statement or '}' in the block, found ${describeToken(peek(p))}`,
      where: "parse.ts: blockStatement",
      why: "Inside a block statement every item is a binding, an assignment, a break or a nested block, so a bare value cannot stand there.",
      how: "Remove the value, or join it to a statement that ends with ';'.",
    });
  }
  advance(p);
  if (peek(p) === ";") advance(p);
  return ok({ kind: "block", statements: list.value });
}

// Parses 'if (condition) statement [else statement]'. A statement has no value, so 'else' is optional here.
function ifStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'if', found ${describeToken(opening)}`,
      where: "parse.ts: ifStatement",
      why: "The condition of an if is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'if (' followed by a boolean condition and ')'.",
    });
  }
  const condition = expr(p);
  if (!condition.ok) return condition;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the condition of 'if', found ${describeToken(closing)}`,
      where: "parse.ts: ifStatement",
      why: "The condition is written in parentheses, so it must be closed before the branch begins.",
      how: "Add ')' after the condition.",
    });
  }
  const thenBranch = branchStatement(p, "if");
  if (!thenBranch.ok) return thenBranch;
  if (peek(p) !== "else") {
    return ok({ kind: "if", condition: condition.value, then: thenBranch.value, otherwise: undefined });
  }
  advance(p);
  const otherwise = branchStatement(p, "if");
  if (!otherwise.ok) return otherwise;
  return ok({ kind: "if", condition: condition.value, then: thenBranch.value, otherwise: otherwise.value });
}

// Parses 'while (condition) statement'. The body is one statement, and a bare 'break;' may end it.
function whileStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'while', found ${describeToken(opening)}`,
      where: "parse.ts: whileStatement",
      why: "The condition of a while is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'while (' followed by a boolean condition and ')'.",
    });
  }
  const outerLoop = p.loop;
  p.loop = "while";
  const condition = expr(p);
  if (!condition.ok) {
    p.loop = outerLoop;
    return condition;
  }
  const closing = advance(p);
  if (closing !== ")") {
    p.loop = outerLoop;
    return err({
      what: `missing ')' to close the condition of 'while', found ${describeToken(closing)}`,
      where: "parse.ts: whileStatement",
      why: "The condition is written in parentheses, so it must be closed before the body begins.",
      how: "Add ')' after the condition.",
    });
  }
  const body = branchStatement(p, "while");
  p.loop = outerLoop;
  if (!body.ok) return body;
  return ok({ kind: "while", condition: condition.value, body: body.value });
}

// One statement as the body of an if or while, in its own block.
function branchStatement(p: Parser, owner: string): Result<Stmt, ProjectError> {
  if (!startsStatement(p)) {
    return err({
      what: `expected a statement in the body of '${owner}', found ${describeToken(peek(p))}`,
      where: "parse.ts: branchStatement",
      why: `The body of '${owner}' is one statement: a binding, an assignment, a break, a block or another if or while.`,
      how: "Write one statement as the body, or wrap several in braces.",
    });
  }
  const outer = p.declared;
  p.declared = new Set();
  const result = statement(p);
  p.declared = outer;
  return result;
}

// Parses 'NAME indexes? = value;' or '*NAME = expr;'. The value is an expression, or an array literal.
function assignment(p: Parser): Result<Stmt, ProjectError> {
  const throughReference = peek(p) === "*";
  if (throughReference) advance(p);
  const name = advance(p) ?? "";
  const indexes: Expr[] = [];
  while (!throughReference && peek(p) === "[") {
    const index = indexOperand(p, name);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  advance(p);
  const value: Result<ArrayNode | Expr, ProjectError> = peek(p) === "[" ? arrayLiteral(p) : expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  return ok({ kind: "assign", name, throughReference, indexes, value: value.value });
}

// Parses '[expr]' after the name of an assignment target or an indexed read, returning the index.
function indexOperand(p: Parser, name: string): Result<Expr, ProjectError> {
  advance(p);
  const index = expr(p);
  if (!index.ok) return index;
  const closing = advance(p);
  if (closing !== "]") {
    return err({
      what: `missing ']' to close the index of ${JSON.stringify(name)}, found ${describeToken(closing)}`,
      where: "parse.ts: indexOperand",
      why: "Every '[' must be matched by a ']' so the index is unambiguous.",
      how: "Add ']' after the index expression.",
    });
  }
  return index;
}

// Consumes the ';' that ends a binding or assignment of the given name.
function endStatement(p: Parser, name: string): Result<void, ProjectError> {
  const semicolon = advance(p);
  if (semicolon !== ";") {
    return err({
      what: `expected ';' after the value of '${name}', found ${describeToken(semicolon)}`,
      where: "parse.ts: endStatement",
      why: "Each binding must end with ';' so the next statement or the final expression is unambiguous.",
      how: "Add ';' after the value expression.",
    });
  }
  return ok(undefined);
}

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
  if (/^\d+(U8)?$/.test(token)) {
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
  if (token !== undefined && /^\d+$/.test(token)) return checkedInteger(Number(token));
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
function endsInStatement(p: Parser, open: number): boolean {
  let start = open;
  for (let level = 0; level < MAX_DEPTH; level++) {
    const close = p.brackets.braceClose.get(start);
    if (close === undefined) return false;
    const last = p.tokens[close - 1];
    if (last === ";") return true;
    if (last !== "}") return false;
    const inner = p.brackets.braceOpen.get(close - 1);
    if (inner === undefined) return false;
    start = inner;
  }
  return false;
}

// Where each bracket opens and closes, computed once per parse so lookahead never rescans the source.
// A bracket with no partner is absent from the maps.
type BracketPairs = {
  readonly braceClose: ReadonlyMap<number, number>;
  readonly braceOpen: ReadonlyMap<number, number>;
  readonly parenClose: ReadonlyMap<number, number>;
  readonly squareClose: ReadonlyMap<number, number>;
};

function pairBrackets(tokens: readonly string[]): BracketPairs {
  const braceClose = new Map<number, number>();
  const braceOpen = new Map<number, number>();
  const parenClose = new Map<number, number>();
  const squareClose = new Map<number, number>();
  const braces: number[] = [];
  const parens: number[] = [];
  const squares: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "{") braces.push(index);
    if (token === "}") {
      const open = braces.pop();
      if (open !== undefined) {
        braceClose.set(open, index);
        braceOpen.set(index, open);
      }
    }
    if (token === "(") parens.push(index);
    if (token === ")") {
      const open = parens.pop();
      if (open !== undefined) parenClose.set(open, index);
    }
    if (token === "[") squares.push(index);
    if (token === "]") {
      const open = squares.pop();
      if (open !== undefined) squareClose.set(open, index);
    }
  }
  return { braceClose, braceOpen, parenClose, squareClose };
}

// True when the next tokens begin a statement.
function startsStatement(p: Parser): boolean {
  return startsStatementAt(p, p.position, 0);
}

// True when a statement begins at 'index': 'let', 'break' or 'while', a block whose body ends in a statement,
// an if whose then-branch is a statement, or an assignment target: an identifier (optionally after '*'),
// followed by any indexes and then '='. An expression never contains '=', so this lookahead is unambiguous.
// 'nesting' bounds the if lookahead.
function startsStatementAt(p: Parser, index: number, nesting: number): boolean {
  const token = p.tokens[index];
  if (token === "let" || token === "break" || token === "while") return true;
  if (token === "{") return endsInStatement(p, index);
  // An 'if' at statement start is an if statement when its then-branch begins a statement. Otherwise it
  // is an if expression, as in 'if (true) 1 else 2'.
  if (token === "if") {
    const opening = index + 1;
    if (nesting >= MAX_DEPTH || p.tokens[opening] !== "(") return false;
    const closing = p.brackets.parenClose.get(opening);
    return closing !== undefined && startsStatementAt(p, closing + 1, nesting + 1);
  }
  if (token === "*") {
    const name = p.tokens[index + 1];
    return name !== undefined && isIdentifier(name) && p.tokens[index + 2] === "=";
  }
  if (token === undefined || !isIdentifier(token)) return false;
  let next = index + 1;
  while (p.tokens[next] === "[") {
    const close = p.brackets.squareClose.get(next);
    if (close === undefined) return false;
    next = close + 1;
  }
  return p.tokens[next] === "=";
}

