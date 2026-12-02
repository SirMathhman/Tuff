import type { ArrayNode, Expr, LoopBody, MatchCase, ValueNode } from "../shared/ast";
import type { ProjectError } from "../shared/errors";
import { checkedInteger, SUFFIXED_INTEGER, suffixedInteger } from "../shared/operations";
import { err, ok, type Result } from "../shared/result";
import { isTypeName, type Operand, type TypeName } from "../shared/types";
import { describeToken, isIdentifier } from "../tokenize/tokenize";
import { advance, MAX_DEPTH, peek, type Parser } from "./parseState";
import { indexOperand, statementList, valueArgument, valueBody } from "./parseStatements";

// Comparison operators, one of which may follow a sum.
export const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

// The error for a value that is expected where the source has ended.
export const unexpectedEnd = (): ProjectError => ({
  code: "syntax",
  what: "unexpected end of source",
  where: "parse.ts: factor",
  why: "The expression is incomplete: a value was expected after the last operator or opening bracket.",
  how: "Add an integer, a variable, '(' or '{' where the expression stops, or remove the trailing operator.",
});

export function integerLiteral(token: string): Result<Operand, ProjectError> {
  const suffixed = SUFFIXED_INTEGER.exec(token);
  if (suffixed === null) return checkedInteger(Number(token));
  return suffixedInteger(suffixed[1] ?? "", suffixed[2] ?? "", false);
}

export function arrayLiteral(p: Parser): Result<ArrayNode, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      code: "limit",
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

export function arrayElements(p: Parser): Result<ArrayNode, ProjectError> {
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
        code: "syntax",
        what: `expected ',' or ']' in an array, found ${describeToken(separator)}`,
        where: "parse.ts: arrayElements",
        why: "Elements of an array are separated by ',' and the array ends with ']', so the list is unambiguous.",
        how: "Add ',' between elements or ']' after the last one.",
      });
    }
  }
}

export function blockExpression(p: Parser): Result<Expr, ProjectError> {
  const outer = p.declared;
  p.declared = new Set();
  const body = valueBody(p);
  p.declared = outer;
  if (!body.ok) return body;
  const closing = advance(p);
  if (closing !== "}") {
    return err({
      code: "syntax",
      what: `missing '}' to close '{', found ${describeToken(closing)}`,
      where: "parse.ts: blockExpression",
      why: "Every '{' must be matched by a '}' so the block's scope and final expression are unambiguous.",
      how: "Add '}' after the block's final expression.",
    });
  }
  return ok({ kind: "block", block: body.value });
}

export function expr(p: Parser): Result<Expr, ProjectError> {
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

export function conjunction(p: Parser): Result<Expr, ProjectError> {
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

export function comparison(p: Parser): Result<Expr, ProjectError> {
  const left = sum(p);
  const operator = peek(p);
  if (!left.ok || operator === undefined || !COMPARISON_OPERATORS.has(operator)) return left;
  advance(p);
  const right = sum(p);
  if (!right.ok) return right;
  return ok({ kind: "binary", operator, left: left.value, right: right.value });
}

export function sum(p: Parser): Result<Expr, ProjectError> {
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

export function term(p: Parser): Result<Expr, ProjectError> {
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

export function factor(p: Parser): Result<Expr, ProjectError> {
  if (p.depth >= MAX_DEPTH) {
    return err({
      code: "limit",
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

export function negativeSuffixedLiteral(token: string): Result<Expr, ProjectError> {
  const suffixed = SUFFIXED_INTEGER.exec(token);
  const literal = suffixedInteger(suffixed?.[1] ?? "", suffixed?.[2] ?? "", true);
  if (!literal.ok) return literal;
  return ok({ kind: "literal", value: literal.value, suffix: literalSuffix(token) });
}

export function dereferenceOperand(p: Parser): Result<Expr, ProjectError> {
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      code: "syntax",
      what: `expected a reference variable after '*', found ${describeToken(name)}`,
      where: "parse.ts: factor",
      why: "'*' reads the value a reference points at, so it must be followed by the name of a reference variable.",
      how: "Write '*' directly before a reference variable, e.g. *y.",
    });
  }
  return ok({ kind: "dereference", name });
}

export function groupedExpression(p: Parser): Result<Expr, ProjectError> {
  const inner = expr(p);
  if (!inner.ok) return inner;
  const closing = advance(p);
  if (closing !== ")") {
    return err({
      code: "syntax",
      what: `missing ')' to close '(', found ${describeToken(closing)}`,
      where: "parse.ts: factor",
      why: "Every '(' must be matched by a ')' so the grouping of the expression is unambiguous.",
      how: "Add ')' after the expression inside the parentheses.",
    });
  }
  return inner;
}

export function factorBody(p: Parser): Result<Expr, ProjectError> {
  const token = advance(p);
  if (token === undefined) return err(unexpectedEnd());
  // A minus directly before a suffixed literal is part of it, so its range check covers the sign: '-128I8' is valid.
  const next = peek(p);
  if (token === "-" && next !== undefined && SUFFIXED_INTEGER.test(next)) {
    advance(p);
    return negativeSuffixedLiteral(next);
  }
  if (token === "-" || token === "!") {
    const operand = factor(p);
    if (!operand.ok) return operand;
    return ok({ kind: "unary", operator: token, operand: operand.value });
  }
  if (token === "*") return dereferenceOperand(p);
  if (token === "(") return groupedExpression(p);
  if (token === "{") return blockExpression(p);
  if (token === "true" || token === "false") return ok({ kind: "literal", value: token === "true", suffix: undefined });
  if (token === "if") return ifExpression(p);
  if (token === "loop") return loopExpression(p);
  if (token === "match") return matchExpression(p);
  if (/^\d+$/.test(token) || SUFFIXED_INTEGER.test(token)) {
    const literal = integerLiteral(token);
    if (!literal.ok) return literal;
    return ok({ kind: "literal", value: literal.value, suffix: literalSuffix(token) });
  }
  if (token === "this") return thisPath(p);
  if (isIdentifier(token)) return identifierExpression(p, token);
  if (token === "[") {
    return err({
      code: "syntax",
      what: "an array literal cannot be used as a value here",
      where: "parse.ts: factor",
      why: "An array is created only as the value of a 'let' binding or an assignment, and its elements are read with an index.",
      how: "Bind the array with let, e.g. let a = [1, 2];, and read an element with a[0].",
    });
  }
  return err({
    code: "syntax",
    what: `unexpected token ${JSON.stringify(token)}`,
    where: "parse.ts: factor",
    why: "A value (an integer, a boolean, a variable, '-', '(' or '{') must appear here, and this token cannot start a value.",
    how: "Replace the token with an integer, 'true', 'false', a declared variable, or a grouped expression.",
  });
}

// What a name starts: 'NAME.this', an index, a call, a struct literal, or a variable with its fields.
function identifierExpression(p: Parser, name: string): Result<Expr, ProjectError> {
  if (outerThisNext(p)) return outerThisPath(p, name);
  if (peek(p) === "[") return indexExpression(p, name);
  if (peek(p) === "(") return callExpression(p, name);
  if (peek(p) === "{") return structLiteral(p, name);
  return fieldPath(p, name);
}

export function indexExpression(p: Parser, name: string): Result<Expr, ProjectError> {
  const indexes: Expr[] = [];
  while (peek(p) === "[") {
    const index = indexOperand(p, name);
    if (!index.ok) return index;
    indexes.push(index.value);
  }
  return ok({ kind: "index", name, indexes });
}

export function ifExpression(p: Parser): Result<Expr, ProjectError> {
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      code: "syntax",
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
      code: "syntax",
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
      code: "syntax",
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

export type Pattern = Operand | "_";

export function pattern(p: Parser): Result<Pattern, ProjectError> {
  const token = advance(p);
  if (token === "_") return ok("_");
  if (token === "true" || token === "false") return ok(token === "true");
  if (token !== undefined && (/^\d+$/.test(token) || SUFFIXED_INTEGER.test(token))) return integerLiteral(token);
  return err({
    code: "syntax",
    what: `expected a pattern after 'case', found ${describeToken(token)}`,
    where: "parse.ts: pattern",
    why: "A case compares the scrutinee with a value, so its pattern must be an integer, 'true', 'false', or '_' to match any value.",
    how: "Write an integer, true, false or _ after 'case'.",
  });
}

export function matchExpression(p: Parser): Result<Expr, ProjectError> {
  const opening = advance(p);
  if (opening !== "(") {
    return err({
      code: "syntax",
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
      code: "syntax",
      what: `missing ')' to close the value of 'match', found ${describeToken(closing)}`,
      where: "parse.ts: matchExpression",
      why: "The value is written in parentheses, so it must be closed before the cases begin.",
      how: "Add ')' after the value.",
    });
  }
  const openingBrace = advance(p);
  if (openingBrace !== "{") {
    return err({
      code: "syntax",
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
        code: "syntax",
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
        code: "syntax",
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
        code: "syntax",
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

export function loopExpression(p: Parser): Result<Expr, ProjectError> {
  const opening = advance(p);
  if (opening !== "{") {
    return err({
      code: "syntax",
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

// The error for a value that is expected where the source has ended.
// An integer literal: digits, optionally followed by a suffix such as 'U8' or 'I64' that limits its range.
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
// Parses '{ statements }' as a block expression, in a fresh block; the value is its final expression.
// Parses 'expr', the lowest precedence: '||' of conjunctions.
// Comparisons do not chain: 'a < b < c' is a syntax error, because the second '<' is not expected.
// Every nested factor (brackets, blocks, negations) counts toward MAX_DEPTH.
// The literal '-' followed by a suffixed integer token, checked as one value.
// '*' NAME, reading the integer a reference variable points at.
// '(' expr ')', which groups an expression without a node of its own.
// Parses one or more indexes after a variable name, e.g. m[1][0].
// Parses '(condition) then-expr else else-expr' after the 'if' keyword.
// A case pattern: an integer or boolean value, or '_' which matches any value.
// Parses '(scrutinee) { case pattern => expr; ... }' after the 'match' keyword.
// Parses 'loop { body }'.
// The statements of a loop body and an optional final expression, then the closing '}'.
export function loopBody(p: Parser): Result<LoopBody, ProjectError> {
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
      code: "syntax",
      what: `missing '}' to close the body of 'loop', found ${describeToken(closing)}`,
      where: "parse.ts: loopBody",
      why: "Every '{' must be matched by a '}' so the body of the loop is unambiguous.",
      how: "Add '}' after the body.",
    });
  }
  return ok({ statements: list.value, trailing });
}

// The type a suffixed literal token carries, or undefined for a plain integer.
export function literalSuffix(token: string): TypeName | undefined {
  const suffix = SUFFIXED_INTEGER.exec(token)?.[2];
  return suffix !== undefined && isTypeName(suffix) ? suffix : undefined;
}

// A call: 'NAME(ARGS)', optionally followed by fields. When the last field is itself called, 'NAME(ARGS).FIELD(ARGS)' is a
// method call on the value the call yields.
function callExpression(p: Parser, name: string): Result<Expr, ProjectError> {
  const args = argumentList(p, name);
  if (!args.ok) return args;
  const fields = fieldNames(p);
  if (!fields.ok) return fields;
  const method = fields.value.at(-1);
  if (method !== undefined && peek(p) === "(") {
    const methodArgs = argumentList(p, method);
    if (!methodArgs.ok) return methodArgs;
    const receiver: Expr = { kind: "call", name, args: args.value, fields: fields.value.slice(0, -1) };
    return ok({ kind: "methodCall", receiver, name: method, args: methodArgs.value });
  }
  return ok({ kind: "call", name, args: args.value, fields: fields.value });
}

// The arguments of a call, from its '(' to its ')'. Each argument is a reference, an array literal or an expression.
function argumentList(p: Parser, name: string): Result<ValueNode[], ProjectError> {
  advance(p);
  const args: ValueNode[] = [];
  while (peek(p) !== ")") {
    const arg = valueArgument(p);
    if (!arg.ok) return arg;
    args.push(arg.value);
    if (peek(p) === ",") {
      advance(p);
    } else if (peek(p) !== ")") {
      return err({
        code: "syntax",
        what: `expected ',' or ')' in the call to ${JSON.stringify(name)}, found ${describeToken(peek(p))}`,
        where: "parseExpressions.ts: argumentList",
        why: "Arguments are separated by commas and the call ends with ')'.",
        how: "Add ',' between arguments or ')' after the last one.",
      });
    }
  }
  advance(p);
  return ok(args);
}

// A variable, or a field of it: 'NAME(.FIELD)*'.
function fieldPath(p: Parser, name: string): Result<Expr, ProjectError> {
  const fields = fieldNames(p);
  if (!fields.ok) return fields;
  const method = fields.value.at(-1);
  if (method !== undefined && peek(p) === "(") {
    const methodArgs = argumentList(p, method);
    if (!methodArgs.ok) return methodArgs;
    const receiver: Expr = fields.value.length === 1 ? { kind: "variable", name } : { kind: "field", name, fields: fields.value.slice(0, -1) };
    return ok({ kind: "methodCall", receiver, name: method, args: methodArgs.value });
  }
  return ok(fields.value.length === 0 ? { kind: "variable", name } : { kind: "field", name, fields: fields.value });
}

// The fields that follow a name or a call, each written as '.FIELD'. The list is empty when no dot follows.
function fieldNames(p: Parser): Result<string[], ProjectError> {
  const fields: string[] = [];
  while (peek(p) === ".") {
    advance(p);
    const field = advance(p);
    if (field === undefined || !isIdentifier(field)) {
      return err({
        code: "syntax",
        what: `expected a field name after '.', found ${describeToken(field)}`,
        where: "parseExpressions.ts: fieldNames",
        why: "A field is written as a name after a dot, such as pt.x.",
        how: "Write the name of the field after the dot.",
      });
    }
    fields.push(field);
  }
  return ok(fields);
}

// A struct literal: 'NAME { FIELD : VALUE, ... }', with a value for each field in any order.
function structLiteral(p: Parser, name: string): Result<Expr, ProjectError> {
  advance(p);
  const fields: { name: string; value: ValueNode }[] = [];
  while (peek(p) !== "}") {
    const fieldName = advance(p);
    if (fieldName === undefined || !isIdentifier(fieldName)) {
      return err({
        code: "syntax",
        what: `expected a field name in the literal of ${JSON.stringify(name)}, found ${describeToken(fieldName)}`,
        where: "parseExpressions.ts: structLiteral",
        why: "Each field of a struct literal is given by name, followed by its value.",
        how: "Write NAME : VALUE for each field, separated by commas.",
      });
    }
    if (advance(p) !== ":") {
      return err({
        code: "syntax",
        what: `expected ':' after the field ${JSON.stringify(fieldName)} in the literal of ${JSON.stringify(name)}`,
        where: "parseExpressions.ts: structLiteral",
        why: "A field's value is written after a colon, so the name and value are unambiguous.",
        how: "Write NAME : VALUE for the field.",
      });
    }
    const value = valueArgument(p);
    if (!value.ok) return value;
    fields.push({ name: fieldName, value: value.value });
    if (peek(p) === ",") {
      advance(p);
    } else if (peek(p) !== "}") {
      return err({
        code: "syntax",
        what: `expected ',' or '}' in the literal of ${JSON.stringify(name)}, found ${describeToken(peek(p))}`,
        where: "parseExpressions.ts: structLiteral",
        why: "Fields are separated by commas and the literal ends with '}'.",
        how: "Add ',' between fields or '}' after the last one.",
      });
    }
  }
  advance(p);
  return ok({ kind: "structLiteral", name, fields });
}

// Whether the next tokens are '.this', so the name before them is a function whose body 'NAME.this' names.
function outerThisNext(p: Parser): boolean {
  return peek(p) === "." && p.tokens[p.position + 1] === "this";
}

// 'NAME.this', the struct of the body of the function NAME. Consumes the dot and 'this'.
function outerThisPath(p: Parser, name: string): Result<Expr, ProjectError> {
  advance(p);
  advance(p);
  return ok({ kind: "outerThis", name });
}

// A bare 'this' is the struct of the current block's bindings. 'this.NAME' names one binding, read through the enclosing
// scopes as a plain name is.
function thisPath(p: Parser): Result<Expr, ProjectError> {
  if (peek(p) !== ".") return ok({ kind: "this" });
  advance(p);
  const name = advance(p);
  if (name === undefined || !isIdentifier(name)) {
    return err({
      code: "syntax",
      what: `expected a name after 'this.', found ${describeToken(name)}`,
      where: "parseExpressions.ts: thisPath",
      why: "'this.' is followed by the name of a binding, which must be an identifier that is not a keyword.",
      how: "Write the name of the binding after 'this.'.",
    });
  }
  if (peek(p) === "(") return callExpression(p, name);
  return fieldPath(p, name);
}
