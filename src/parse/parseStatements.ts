import type { ArrayNode, Expr, FnParam, ReferenceNode, Stmt, ValueBlock, ValueNode } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
import { isTypeName, type Ty } from "../shared/types";
import { describeToken, isIdentifier } from "../tokenize/tokenize";
import { advance, MAX_DEPTH, peek, type Parser } from "./parseState";

export function valueBody(p: Parser): Result<ValueBlock, ProjectError> {
  const list = statementList(p);
  if (!list.ok) return list;
  const result = p.rules.expr(p);
  if (!result.ok) return result;
  return ok({ statements: list.value, result: result.value });
}

export function statementList(p: Parser): Result<Stmt[], ProjectError> {
  const statements: Stmt[] = [];
  while (startsStatement(p)) {
    const result = statement(p);
    if (!result.ok) return result;
    statements.push(result.value);
  }
  return ok(statements);
}

export function statement(p: Parser): Result<Stmt, ProjectError> {
  const next = peek(p);
  if (next === "let") return binding(p);
  if (next === "break") return breakStatement(p);
  if (next === "{") return blockStatement(p);
  if (next === "if") return ifStatement(p);
  if (next === "while") return whileStatement(p);
  if (next === "fn") return fnStatement(p);
  if (next === "struct") return structStatement(p);
  return assignment(p);
}

export function binding(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      code: "syntax",
      what: `expected a variable name after 'let', found ${describeToken(name)}`,
      where: "parseStatements.ts: binding",
      why: "A 'let' binding must introduce a name that is an identifier and is not a keyword.",
      how: "Write 'let' followed by a name such as x, e.g. let x = 2;.",
    });
  }
  let annotation: Ty | undefined;
  if (peek(p) === ":") {
    advance(p);
    const parsed = typeAnnotation(p, name);
    if (!parsed.ok) return parsed;
    annotation = parsed.value;
  }
  const equals = advance(p);
  if (equals !== "=") {
    return err({
      code: "syntax",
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
      code: "name",
      what: `variable ${JSON.stringify(name)} is already declared in this block`,
      where: "parseStatements.ts: binding",
      why: "Each name may be bound only once per block, so a second binding of the same name is ambiguous.",
      how: "Rename one of the bindings or remove the duplicate; an inner block may shadow the name instead.",
    });
  }
  p.declared.add(name);
  return ok({ kind: "let", name, mutable, annotation, init: init.value });
}

export function reference(p: Parser): Result<ReferenceNode, ProjectError> {
  advance(p);
  const mutable = peek(p) === "mut";
  if (mutable) advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      code: "syntax",
      what: `expected a variable name after '&', found ${describeToken(name)}`,
      where: "parseStatements.ts: reference",
      why: "A reference points at a named variable, so '&' must be followed by that variable's name.",
      how: "Write '&' directly before a variable, e.g. let y = &x;.",
    });
  }
  return ok({ kind: "reference", name, mutable });
}

export function breakStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const frame = p.loop;
  if (frame === undefined) {
    return err({
      code: "syntax",
      what: "'break' outside of a loop",
      where: "parseStatements.ts: breakStatement",
      why: "'break' ends the innermost loop, so it has no meaning where no loop is running.",
      how: "Move the 'break' into the body of a 'loop' or 'while', or remove it.",
    });
  }
  if (frame === "while") {
    if (peek(p) !== ";") {
      return err({
        code: "syntax",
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
      code: "syntax",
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

export function blockStatement(p: Parser): Result<Stmt, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      code: "limit",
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
      code: "syntax",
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

export function ifStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      code: "syntax",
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
      code: "syntax",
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

export function whileStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      code: "syntax",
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
      code: "syntax",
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

export function branchStatement(p: Parser, owner: string): Result<Stmt, ProjectError> {
  if (!startsStatement(p)) {
    return err({
      code: "syntax",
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

export function assignment(p: Parser): Result<Stmt, ProjectError> {
  const throughReference = peek(p) === "*";
  if (throughReference) advance(p);
  let name = advance(p) ?? "";
  if (!throughReference && name === "this" && peek(p) === ".") {
    advance(p);
    name = advance(p) ?? "";
  }
  const indexes: Expr[] = [];
  while (!throughReference && peek(p) === "[") {
    const index = indexOperand(p, name);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  const fields: string[] = [];
  if (!throughReference) {
    if (indexes.length > 0 && peek(p) === ".") {
      return err({
        code: "syntax",
        what: `a field cannot follow an index in an assignment to ${JSON.stringify(name)}`,
        where: "parseStatements.ts: assignment",
        why: "A write reaches a field of a variable directly, so a field after an index is not supported.",
        how: "Write the field of the variable directly, or assign the whole element.",
      });
    }
    while (peek(p) === ".") {
      advance(p);
      const field = advance(p);
      if (field === undefined || !isIdentifier(field)) {
        return err({
          code: "syntax",
          what: `expected a field name after '.', found ${describeToken(field)}`,
          where: "parseStatements.ts: assignment",
          why: "A field is written as a name after a dot, such as pt.x.",
          how: "Write the name of the field after the dot.",
        });
      }
      fields.push(field);
    }
  }
  advance(p);
  const value: Result<ArrayNode | Expr, ProjectError> = peek(p) === "[" ? p.rules.arrayLiteral(p) : p.rules.expr(p);
  if (!value.ok) return value;
  const ended = endStatement(p, name);
  if (!ended.ok) return ended;
  return ok({ kind: "assign", name, throughReference, indexes, fields, value: value.value });
}

export function indexOperand(p: Parser, name: string): Result<Expr, ProjectError> {
  advance(p);
  const index = p.rules.expr(p);
  if (!index.ok) return index;
  const closing = advance(p);
  if (closing !== "]") {
    return err({
      code: "index",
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
      code: "syntax",
      what: `expected ';' after the value of '${name}', found ${describeToken(semicolon)}`,
      where: "parseStatements.ts: endStatement",
      why: "Each binding must end with ';' so the next statement or the final expression is unambiguous.",
      how: "Add ';' after the value expression.",
    });
  }
  return ok(undefined);
}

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

export function startsStatement(p: Parser): boolean {
  return startsStatementAt(p, p.position, 0);
}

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
  if (token === "let" || token === "break" || token === "while" || token === "fn" || token === "struct") return true;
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
  if (token === "this" && p.tokens[index + 1] === ".") return startsStatementAt(p, index + 2, nesting);
  if (token === undefined || !isIdentifier(token)) return false;
  let next = index + 1;
  while (p.tokens[next] === "[") {
    const close = p.brackets.squareClose.get(next);
    if (close === undefined) return false;
    next = close + 1;
  }
  while (p.tokens[next] === "." && isIdentifier(p.tokens[next + 1] ?? "")) next += 2;
  return p.tokens[next] === "=";
}

// Parses the type after ':': a type name, a reference '*T' or '*mut T', or an array '[T; n]' of a type.
export function typeAnnotation(p: Parser, name: string, depth = 0): Result<Ty, ProjectError> {
  if (depth >= MAX_DEPTH) {
    return err({
      code: "limit",
      what: `type nests deeper than ${MAX_DEPTH} levels`,
      where: "parseStatements.ts: typeAnnotation",
      why: "Each array type nests one level deeper, and past this limit parsing would exhaust the call stack.",
      how: "Reduce the nesting of array types.",
    });
  }
  if (peek(p) === "[") {
    advance(p);
    const element = typeAnnotation(p, name, depth + 1);
    if (!element.ok) return element;
    const semicolon = advance(p);
    const length = advance(p);
    const closing = advance(p);
    if (semicolon !== ";" || length === undefined || !/^\d+$/.test(length) || closing !== "]") {
      return err({
        code: "syntax",
        what: `expected '; length]' after the element type of an array, found ${describeToken(semicolon)} ${describeToken(length)}`,
        where: "parseStatements.ts: typeAnnotation",
        why: "An array type gives its element type and its length, as [U8; 2].",
        how: "Write the length as a plain integer after ';', then ']', e.g. let a : [U8; 2] = [1U8, 2U8];.",
      });
    }
    return ok({ element: element.value, length: Number(length) });
  }
  const reference = peek(p) === "*";
  if (reference) advance(p);
  const mutable = reference && peek(p) === "mut";
  if (mutable) advance(p);
  const typeName = advance(p);
  if (typeName !== undefined && !isTypeName(typeName) && isIdentifier(typeName) && !reference) return ok({ named: typeName });
  if (typeName === undefined || !isTypeName(typeName)) {
    return err({
      code: "syntax",
      what: `expected a type after ':', found ${describeToken(typeName)}`,
      where: "parseStatements.ts: binding",
      why: "A type annotation names one of U8, U16, U32, U64, I8, I16, I32, I64 or Bool, or a reference to one of them written *T or *mut T.",
      how: `Write one of those names after ':', e.g. let ${name} : *mut U8 = &mut x;.`,
    });
  }
  return ok(reference ? { target: typeName, mutable } : typeName);
}

// A function declaration: 'fn NAME(PARAM : TYPE, ...) [: TYPE] => VALUE;'. The name joins the block's names, and the
// body is checked with the parameters in scope. A break inside the body cannot reach a loop around the declaration.
export function fnStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      code: "syntax",
      what: `expected a function name after 'fn', found ${describeToken(name)}`,
      where: "parseStatements.ts: fnStatement",
      why: "A function declaration gives its name after 'fn', and the name must be an identifier that is not a keyword.",
      how: "Write 'fn' followed by a name, e.g. fn add(a : I32, b : I32) : I32 => a + b;.",
    });
  }
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      code: "syntax",
      what: `expected '(' after the function name, found ${describeToken(opening)}`,
      where: "parseStatements.ts: fnStatement",
      why: "The parameters of a function are written in parentheses after its name.",
      how: `Write '(' after the name, e.g. fn ${name}() => 1;.`,
    });
  }
  const params: FnParam[] = [];
  while (peek(p) !== ")") {
    const paramName = advance(p);
    if (paramName === undefined || !isIdentifier(paramName)) {
      return err({
        code: "syntax",
        what: `expected a parameter name in ${JSON.stringify(name)}, found ${describeToken(paramName)}`,
        where: "parseStatements.ts: fnStatement",
        why: "Each parameter is a name followed by its type, and the name must be an identifier that is not a keyword.",
        how: "Write each parameter as NAME : TYPE, separated by commas.",
      });
    }
    if (advance(p) !== ":") {
      return err({
        code: "syntax",
        what: `expected ':' after the parameter ${JSON.stringify(paramName)}`,
        where: "parseStatements.ts: fnStatement",
        why: "A parameter's type is written after a colon, so the name and type are unambiguous.",
        how: "Write NAME : TYPE for the parameter.",
      });
    }
    const type = typeAnnotation(p, paramName);
    if (!type.ok) return type;
    if (params.some((param) => param.name === paramName)) {
      return err({
        code: "name",
        what: `parameter ${JSON.stringify(paramName)} is declared twice in ${JSON.stringify(name)}`,
        where: "parseStatements.ts: fnStatement",
        why: "Each parameter of a function has its own name, so a second parameter of the same name is ambiguous.",
        how: "Rename one of the parameters.",
      });
    }
    params.push({ name: paramName, type: type.value });
    if (peek(p) === ",") {
      advance(p);
    } else if (peek(p) !== ")") {
      return err({
        code: "syntax",
        what: `expected ',' or ')' after a parameter of ${JSON.stringify(name)}, found ${describeToken(peek(p))}`,
        where: "parseStatements.ts: fnStatement",
        why: "Parameters are separated by commas and the list ends with ')'.",
        how: "Add ',' between parameters or ')' after the last one.",
      });
    }
  }
  advance(p);
  let returnType: Ty | undefined;
  if (peek(p) === ":") {
    advance(p);
    const parsed = typeAnnotation(p, name);
    if (!parsed.ok) return parsed;
    returnType = parsed.value;
  }
  if (advance(p) !== "=>") {
    return err({
      code: "syntax",
      what: `expected '=>' before the body of ${JSON.stringify(name)}`,
      where: "parseStatements.ts: fnStatement",
      why: "The body of a function follows '=>', so where the signature ends is unambiguous.",
      how: `Write '=>' and then the body, e.g. fn ${name}() => 1;.`,
    });
  }
  const outerDeclared = p.declared;
  const outerLoop = p.loop;
  p.declared = new Set(params.map((param) => param.name));
  p.loop = undefined;
  const body = valueArgument(p);
  p.declared = outerDeclared;
  p.loop = outerLoop;
  if (!body.ok) return body;
  // A block body ends at its '}', so the ';' after it is optional; any other body needs the ';'.
  if (body.value.kind !== "block" || peek(p) === ";") {
    const ended = endStatement(p, name);
    if (!ended.ok) return ended;
  }
  if (p.declared.has(name)) {
    return err({
      code: "name",
      what: `variable ${JSON.stringify(name)} is already declared in this block`,
      where: "parseStatements.ts: fnStatement",
      why: "Each name may be bound only once per block, so a function cannot share its name with a variable or another function there.",
      how: "Rename the function or the other binding.",
    });
  }
  p.declared.add(name);
  return ok({ kind: "fn", name, params, returnType, body: body.value });
}

// A value passed to a call or returned by a function: a reference, an array literal, or an expression.
export function valueArgument(p: Parser): Result<ValueNode, ProjectError> {
  if (peek(p) === "&") return reference(p);
  if (peek(p) === "[") return p.rules.arrayLiteral(p);
  return p.rules.expr(p);
}

// A struct declaration: 'struct NAME { [mut] FIELD : TYPE, ... }'. The name joins the block's names, and each field's type
// may name a struct declared before it. A field marked mut may be written when the struct variable is let mut.
export function structStatement(p: Parser): Result<Stmt, ProjectError> {
  advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      code: "syntax",
      what: `expected a struct name after 'struct', found ${describeToken(name)}`,
      where: "parseStatements.ts: structStatement",
      why: "A struct declaration gives its name after 'struct', and the name must be an identifier that is not a keyword.",
      how: "Write 'struct' followed by a name, e.g. struct Point { x : I32, y : I32 }.",
    });
  }
  const opening = advance(p);
  if (opening !== "{") {
    return err({
      code: "syntax",
      what: `expected '{' after the struct name, found ${describeToken(opening)}`,
      where: "parseStatements.ts: structStatement",
      why: "The fields of a struct are written in braces after its name.",
      how: `Write '{' after the name, e.g. struct ${name} { x : I32 }.`,
    });
  }
  const fields: { name: string; type: Ty; mutable: boolean }[] = [];
  while (peek(p) !== "}") {
    const mutable = peek(p) === "mut";
    if (mutable) advance(p);
    const fieldName = advance(p);
    if (fieldName === undefined || !isIdentifier(fieldName)) {
      return err({
        code: "syntax",
        what: `expected a field name in ${JSON.stringify(name)}, found ${describeToken(fieldName)}`,
        where: "parseStatements.ts: structStatement",
        why: "Each field is a name followed by its type, and the name must be an identifier that is not a keyword.",
        how: "Write each field as NAME : TYPE, separated by commas.",
      });
    }
    if (advance(p) !== ":") {
      return err({
        code: "syntax",
        what: `expected ':' after the field ${JSON.stringify(fieldName)}`,
        where: "parseStatements.ts: structStatement",
        why: "A field's type is written after a colon, so the name and type are unambiguous.",
        how: "Write NAME : TYPE for the field.",
      });
    }
    const type = typeAnnotation(p, fieldName);
    if (!type.ok) return type;
    if (fields.some((field) => field.name === fieldName)) {
      return err({
        code: "name",
        what: `field ${JSON.stringify(fieldName)} is declared twice in ${JSON.stringify(name)}`,
        where: "parseStatements.ts: structStatement",
        why: "Each field of a struct has its own name, so a second field of the same name is ambiguous.",
        how: "Rename one of the fields.",
      });
    }
    fields.push({ name: fieldName, type: type.value, mutable });
    if (peek(p) === ",") {
      advance(p);
    } else if (peek(p) !== "}") {
      return err({
        code: "syntax",
        what: `expected ',' or '}' after a field of ${JSON.stringify(name)}, found ${describeToken(peek(p))}`,
        where: "parseStatements.ts: structStatement",
        why: "Fields are separated by commas and the field list ends with '}'.",
        how: "Add ',' between fields or '}' after the last one.",
      });
    }
  }
  advance(p);
  if (p.declared.has(name)) {
    return err({
      code: "name",
      what: `variable ${JSON.stringify(name)} is already declared in this block`,
      where: "parseStatements.ts: structStatement",
      why: "Each name may be bound only once per block, so a struct cannot share its name with a variable or function there.",
      how: "Rename the struct or the other binding.",
    });
  }
  p.declared.add(name);
  return ok({ kind: "struct", name, fields });
}
