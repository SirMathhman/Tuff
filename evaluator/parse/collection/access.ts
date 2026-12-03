import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { IdentifierToken, ThisToken, Token } from "../../../lexer/tokens.ts";
import type { Expr, FieldExpr, IndexExpr, LetStatement, NameExpr, ThisExpr } from "../../ast/ast.ts";
import type { NameScope } from "../../ast/atoms.ts";
import { describeFound, MAX_NESTING, type Cursor, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";
import { callOperand, startsCall } from "./call";

/**
 * Reports whether the token at an index is of a given bracket kind.
 * @param tokens The tokens.
 * @param index Index of the token to check.
 * @param bracket The bracket character.
 * @returns True if that token is the bracket.
 */
export function isBracket(tokens: Token[], index: number, bracket: "[" | "]"): boolean {
  const token = tokens[index];
  return token?.kind === "bracket" && token.bracket === bracket;
}

/**
 * Parses the accessors that follow a name: `.field` reads a field, and `[index]` reads an element.
 * @param cursor The read position, at the name.
 * @param token The name's token.
 * @param parseExpression Parses each index.
 * @returns Ok with the name, or the chain of reads built on it, or Err describing the failure.
 */
export function accessChain(cursor: Cursor, token: IdentifierToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const base: NameExpr = { kind: "name", name: token.name, position: token.position, scope: "visible" };
  cursor.index++;
  return chainFrom(cursor, base, parseExpression);
}

/**
 * Parses the accessors that follow a base expression, one after another.
 * @param cursor The read position, just past the base.
 * @param base The expression the accessors apply to.
 * @param parseExpression Parses each index.
 * @returns Ok with the chain of reads built on the base, or Err describing the failure.
 */
function chainFrom(cursor: Cursor, base: Expr, parseExpression: ParseExpression): Result<Expr, TuffError> {
  let expr: Expr = base;

  while (cursor.tokens[cursor.index]?.kind === "dot" || isBracket(cursor.tokens, cursor.index, "[")) {
    const next = accessor(cursor, expr, parseExpression);
    if (!next.ok) return next;
    expr = next.value;
  }
  return { ok: true, value: expr };
}

/**
 * Reports whether a module path starts at an index: a name, then one or more `::name`, then a field read `.name`, as in lib::bar.x.
 * A path without the field read is an enum variant, such as Color::Red, so it does not start a module path.
 * @param tokens The tokens.
 * @param index Index of the first name's token.
 * @returns True if a module path starts there.
 */
export function startsModulePath(tokens: Token[], index: number): boolean {
  let next = index + 1;
  while (tokens[next]?.kind === "doubleColon" && tokens[next + 1]?.kind === "identifier") next += 2;
  return next > index + 1 && tokens[next]?.kind === "dot" && tokens[next + 1]?.kind === "identifier";
}

/**
 * Parses `this`. Followed by a dot and a name, it reads that name and the accessors that follow it; the name is read from the blocks in
 * scope, but not from an imported module. Written alone, it is the record of the innermost block's names.
 * @param cursor The read position, at the this keyword.
 * @param token The this keyword's token.
 * @param parseExpression Parses each index.
 * @returns Ok with the record or the local read and its accessors, or Err if a dot is not followed by a name.
 */
export function localChain(cursor: Cursor, token: ThisToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const dot = cursor.tokens[cursor.index + 1];

  if (dot?.kind !== "dot") {
    cursor.index++;
    const record: ThisExpr = { kind: "this", position: token.position };
    return { ok: true, value: record };
  }

  const nameToken = cursor.tokens[cursor.index + 2];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? dot.position, {
      message: 'Expected ".name" after "this".',
      context: `${describeFound(nameToken)} where a name should follow the dot after "this" at position ${token.position}`,
      why: '"this.name" reads a name declared in a block in scope, so the dot must be followed by that name.',
      fix: 'Write the name after the dot, such as this.x, or write this alone for the record of the block\'s names.',
    });
  }

  if (startsCall(cursor.tokens, cursor.index + 2)) {
    cursor.index += 2;
    return callChain(cursor, nameToken, parseExpression, "this");
  }
  cursor.index += 3;
  const base: NameExpr = { kind: "name", name: nameToken.name, position: nameToken.position, scope: "this" };
  return chainFrom(cursor, base, parseExpression);
}

/**
 * Parses a method call that follows a call, `.name(...)`, which calls a function of the record the call returned.
 * @param cursor The read position, just past the call.
 * @param receiver The hidden name that the record is bound to.
 * @param parseExpression Parses each argument.
 * @returns Ok with the method call, or undefined if no method call follows, or Err describing the failure.
 */
function methodCall(cursor: Cursor, receiver: NameExpr, parseExpression: ParseExpression): Result<Expr | undefined, TuffError> {
  const dot = cursor.tokens[cursor.index];
  const nameToken = cursor.tokens[cursor.index + 1];
  if (dot?.kind !== "dot" || nameToken?.kind !== "identifier" || !startsCall(cursor.tokens, cursor.index + 1)) return { ok: true, value: undefined };

  cursor.index++;
  const invoked = callOperand(cursor, nameToken, parseExpression, "visible");
  if (!invoked.ok) return invoked;
  if (invoked.value.kind !== "call") return invoked;
  return { ok: true, value: { ...invoked.value, receiver } };
}

/**
 * Parses a call and any accessors that follow it. A call with accessors, such as Wrapper().x, becomes a block that binds the call's
 * result to a hidden name and then reads the accessors from that name. The hidden name is the call's own text, such as Wrapper(), which
 * no declared name can equal and which reads naturally in an error. A call without accessors is the call itself.
 * @param cursor The read position, at the called name's token.
 * @param nameToken The called name's token.
 * @param parseExpression Parses each argument and index.
 * @param scope How the called name is written.
 * @returns Ok with the call, or the block that reads its accessors, or Err describing the failure.
 */
export function callChain(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression, scope: NameScope): Result<Expr, TuffError> {
  const call = callOperand(cursor, nameToken, parseExpression, scope);
  if (!call.ok) return call;
  const hidden = `${nameToken.name}()`;
  const receiver: NameExpr = { kind: "name", name: hidden, position: nameToken.position, scope: "visible", hidden: true };
  const method = methodCall(cursor, receiver, parseExpression);
  if (!method.ok) return method;

  const accessed = method.value !== undefined || cursor.tokens[cursor.index]?.kind === "dot" || isBracket(cursor.tokens, cursor.index, "[");
  if (!accessed) return call;
  const read = chainFrom(cursor, method.value ?? receiver, parseExpression);
  if (!read.ok) return read;
  const bound: LetStatement = { kind: "let", name: hidden, value: call.value, mutable: false, exported: false, position: nameToken.position, namePosition: nameToken.position, hidden: true };
  return { ok: true, value: { kind: "block", body: { statements: [bound], result: read.value } } };
}

/**
 * Parses a module path, `lib::bar`, and the accessors that follow it. The path names one module, whose key is its names joined with "/".
 * @param cursor The read position, at the first name of the path.
 * @param token The first name's token.
 * @param parseExpression Parses each index.
 * @returns Ok with the chain of reads built on the module's name, or Err describing the failure.
 */
export function modulePathChain(cursor: Cursor, token: IdentifierToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const names = [token.name];
  cursor.index++;

  while (cursor.tokens[cursor.index]?.kind === "doubleColon") {
    const name = cursor.tokens[cursor.index + 1];
    if (name?.kind === "identifier") names.push(name.name);
    cursor.index += 2;
  }
  const base: NameExpr = { kind: "name", name: names.join("/"), position: token.position, scope: "visible" };
  return chainFrom(cursor, base, parseExpression);
}

/**
 * Parses one accessor applied to an expression, `.field` or `[index]`.
 * @param cursor The read position, at the dot or the opening bracket.
 * @param base The expression the accessor applies to.
 * @param parseExpression Parses an index.
 * @returns Ok with the field or element read, or Err describing the failure.
 */
function accessor(cursor: Cursor, base: Expr, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "dot") return fieldAccessor(cursor, base, token.position);
  return indexAccessor(cursor, base, parseExpression);
}

/**
 * Parses `.name` after an expression.
 * @param cursor The read position, at the dot.
 * @param base The struct expression.
 * @param dot Zero-based source index of the dot.
 * @returns Ok with the field read, or Err if no name follows the dot.
 */
function fieldAccessor(cursor: Cursor, base: Expr, dot: number): Result<Expr, TuffError> {
  const nameToken = cursor.tokens[cursor.index + 1];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? dot, {
      message: 'Expected a field name after ".".',
      context: `${describeFound(nameToken)} where a field name should follow the dot at position ${dot}`,
      why: "A dot reads a field of a struct, and a field is named by an identifier.",
      fix: "Write the field's name after the dot, such as pt.x.",
    });
  }
  cursor.index += 2;
  const field: FieldExpr = { kind: "field", base, name: nameToken.name, position: dot };
  return { ok: true, value: field };
}

/**
 * Parses `[index]` after an expression.
 * @param cursor The read position, at the opening bracket.
 * @param base The array expression.
 * @param parseExpression Parses the index.
 * @returns Ok with the element read, or Err describing the failure.
 */
function indexAccessor(cursor: Cursor, base: Expr, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const open = cursor.tokens[cursor.index];
  if (cursor.depth >= MAX_NESTING || open === undefined) return nestingError(open?.position ?? cursor.sourceLength);
  cursor.index++;
  cursor.depth++;
  const index = parseExpression(cursor);
  cursor.depth--;
  if (!index.ok) return index;

  if (!isBracket(cursor.tokens, cursor.index, "]")) {
    return invalidSource(cursor.tokens[cursor.index]?.position ?? cursor.sourceLength, {
      message: `Expected "]" to close the index opened at position ${open.position}.`,
      context: `${describeFound(cursor.tokens[cursor.index])} where "]" should close the index`,
      why: "An index is enclosed in square brackets, so the closing bracket is required after it.",
      fix: 'Write "]" after the index, such as a[0].',
    });
  }
  cursor.index++;
  const element: IndexExpr = { kind: "index", base, index: index.value, position: open.position };
  return { ok: true, value: element };
}
