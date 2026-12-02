import type { ArrayNode, Expr, ReferenceNode, Stmt, ValueBlock } from "./ast.ts";
import type { ProjectError } from "./errors.ts";
import { advance, MAX_DEPTH, peek, type Parser } from "./parseState.ts";
import { err, ok, type Result } from "./result.ts";
import { describeToken, isIdentifier } from "./tokenize.ts";

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
export function valueBody(p: Parser): Result<ValueBlock, ProjectError> {
  const list = statementList(p);
  if (!list.ok) return list;
  const result = p.rules.expr(p);
  if (!result.ok) return result;
  return ok({ statements: list.value, result: result.value });
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
export function statementList(p: Parser): Result<Stmt[], ProjectError> {
  const statements: Stmt[] = [];
  while (startsStatement(p)) {
    const result = statement(p);
    if (!result.ok) return result;
    statements.push(result.value);
  }
  return ok(statements);
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
export function statement(p: Parser): Result<Stmt, ProjectError> {
  const next = peek(p);
  if (next === "let") return binding(p);
  if (next === "break") return breakStatement(p);
  if (next === "{") return blockStatement(p);
  if (next === "if") return ifStatement(p);
  if (next === "while") return whileStatement(p);
  return assignment(p);
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
// Parses 'let [mut] NAME = (reference | arrayLiteral | expr);' and records the name in the current block.
export function binding(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      what: `expected a variable name after 'let', found ${describeToken(name)}`,
      where: "parseStatements.ts: binding",
      why: "A 'let' binding must introduce a name that is an identifier and is not a keyword.",
      how: "Write 'let' followed by a name such as x, e.g. let x = 2;.",
    });
  }
  const equals = advance(p);
  if (equals !== "=") {
    return err({
      what: `expected '=' after 'let ${name}', found ${describeToken(equals)}`,
      where: "parseStatements.ts: binding",
      why: "A binding assigns its value with '=' placed directly after the name.",
      how: `Write 'let ${name} = <expression>;'.`,
    });
  }
  const init: Result<ArrayNode | ReferenceNode | Expr, ProjectError> =
    peek(p) === "&" ? reference(p) : peek(p) === "[" ? p.rules.arrayLiteral(p) : p.rules.expr(p);
  if (!init.ok) return init;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  if (p.declared.has(name)) {
    return err({
      what: `variable ${JSON.stringify(name)} is already declared in this block`,
      where: "parseStatements.ts: binding",
      why: "Each name may be bound only once per block, so a second binding of the same name is ambiguous.",
      how: "Rename one of the bindings or remove the duplicate; an inner block may shadow the name instead.",
    });
  }
  p.declared.add(name);
  return ok({ kind: "let", name, mutable, init: init.value });
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
// Parses 'let [mut] NAME = (reference | arrayLiteral | expr);' and records the name in the current block.
// Parses '&NAME' or '&mut NAME', which must be the whole value of a let binding.
export function reference(p: Parser): Result<ReferenceNode, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      what: `expected a variable name after '&', found ${describeToken(name)}`,
      where: "parseStatements.ts: reference",
      why: "A reference points at a named variable, so '&' must be followed by that variable's name.",
      how: "Write '&' directly before a variable, e.g. let y = &x;.",
    });
  }
  return ok({ kind: "reference", name, mutable });
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
// Parses 'let [mut] NAME = (reference | arrayLiteral | expr);' and records the name in the current block.
// Parses '&NAME' or '&mut NAME', which must be the whole value of a let binding.
// Parses 'break expr;' or, in a while, 'break;'.
export function breakStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const frame = p.loop;
  if (frame === undefined) {
    return err({
      what: "'break' outside of a loop",
      where: "parseStatements.ts: breakStatement",
      why: "'break' ends the innermost loop, so it has no meaning where no loop is running.",
      how: "Move the 'break' into the body of a 'loop' or 'while', or remove it.",
    });
  }
  if (frame === "while") {
    if (peek(p) !== ";") {
      return err({
        what: "'break' has a value inside 'while'",
        where: "parseStatements.ts: breakStatement",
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
      where: "parseStatements.ts: breakStatement",
      why: "The value of a loop is the value of its break, so a break must carry one.",
      how: "Write 'break <value>;' with the value the loop should produce.",
    });
  }
  const value = p.rules.expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, "break");
  if (!ended.ok) return ended;
  return ok({ kind: "break", value: value.value });
}

// Statements, then the final expression that gives the block its value. Shared by the program and blocks.
// Zero or more statements.
// One statement: a binding, an assignment, a break, a block statement, an if or a while statement.
// Parses 'let [mut] NAME = (reference | arrayLiteral | expr);' and records the name in the current block.
// Parses '&NAME' or '&mut NAME', which must be the whole value of a let binding.
// Parses 'break expr;' or, in a while, 'break;'.
// Parses '{ statements }' in a fresh block, with an optional ';' after it. The block has no value.
// Nested block statements count toward MAX_DEPTH, as factors do.
export function blockStatement(p: Parser): Result<Stmt, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      what: `expression nests deeper than ${MAX_DEPTH} levels`,
      where: "parseStatements.ts: blockStatement",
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
      where: "parseStatements.ts: blockStatement",
      why: "Inside a block statement every item is a binding, an assignment, a break or a nested block, so a bare value cannot stand there.",
      how: "Remove the value, or join it to a statement that ends with ';'.",
    });
  }
  advance(p);
  if (peek(p) === ";") advance(p);
  return ok({ kind: "block", statements: list.value });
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
export function ifStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'if', found ${describeToken(opening)}`,
      where: "parseStatements.ts: ifStatement",
      why: "The condition of an if is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'if (' followed by a boolean condition and ')'.",
    });
  }
  const condition = p.rules.expr(p);
  if (!condition.ok) return condition;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      what: `missing ')' to close the condition of 'if', found ${describeToken(closing)}`,
      where: "parseStatements.ts: ifStatement",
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
export function whileStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      what: `expected '(' after 'while', found ${describeToken(opening)}`,
      where: "parseStatements.ts: whileStatement",
      why: "The condition of a while is written in parentheses, so where it ends is unambiguous.",
      how: "Write 'while (' followed by a boolean condition and ')'.",
    });
  }
  const outerLoop = p.loop;
  p.loop = "while";
  const condition = p.rules.expr(p);
  if (!condition.ok) {
    p.loop = outerLoop;
    return condition;
  }
  const closing = advance(p);
  if (closing !== ")") {
    p.loop = outerLoop;
    return err({
      what: `missing ')' to close the condition of 'while', found ${describeToken(closing)}`,
      where: "parseStatements.ts: whileStatement",
      why: "The condition is written in parentheses, so it must be closed before the body begins.",
      how: "Add ')' after the condition.",
    });
  }
  const body = branchStatement(p, "while");
  p.loop = outerLoop;
  if (!body.ok) return body;
  return ok({ kind: "while", condition: condition.value, body: body.value });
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
export function branchStatement(p: Parser, owner: string): Result<Stmt, ProjectError> {
  if (!startsStatement(p)) {
    return err({
      what: `expected a statement in the body of '${owner}', found ${describeToken(peek(p))}`,
      where: "parseStatements.ts: branchStatement",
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
export function assignment(p: Parser): Result<Stmt, ProjectError> {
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
  const value: Result<ArrayNode | Expr, ProjectError> = peek(p) === "[" ? p.rules.arrayLiteral(p) : p.rules.expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  return ok({ kind: "assign", name, throughReference, indexes, value: value.value });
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
export function indexOperand(p: Parser, name: string): Result<Expr, ProjectError> {
  advance(p);
  const index = p.rules.expr(p);
  if (!index.ok) return index;
  const closing = advance(p);
  if (closing !== "]") {
    return err({
      what: `missing ']' to close the index of ${JSON.stringify(name)}, found ${describeToken(closing)}`,
      where: "parseStatements.ts: indexOperand",
      why: "Every '[' must be matched by a ']' so the index is unambiguous.",
      how: "Add ']' after the index expression.",
    });
  }
  return index;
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
export function endStatement(p: Parser, name: string): Result<void, ProjectError> {
  const semicolon = advance(p);
  if (semicolon !== ";") {
    return err({
      what: `expected ';' after the value of '${name}', found ${describeToken(semicolon)}`,
      where: "parseStatements.ts: endStatement",
      why: "Each binding must end with ';' so the next statement or the final expression is unambiguous.",
      how: "Add ';' after the value expression.",
    });
  }
  return ok(undefined);
}

// ---- lookahead and bracket pairing ----

// True when the body of the block opened at 'open' ends in ';', or ends in a nested block statement.
// The nested case is followed iteratively, and stops after MAX_DEPTH levels.
export function endsInStatement(p: Parser, open: number): boolean {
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

// ---- lookahead and bracket pairing ----

// True when the body of the block opened at 'open' ends in ';', or ends in a nested block statement.
// The nested case is followed iteratively, and stops after MAX_DEPTH levels.
// Where each bracket opens and closes, computed once per parse so lookahead never rescans the source.
// A bracket with no partner is absent from the maps.
// True when the next tokens begin a statement.
export function startsStatement(p: Parser): boolean {
  return startsStatementAt(p, p.position, 0);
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
export function startsStatementAt(p: Parser, index: number, nesting: number): boolean {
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
