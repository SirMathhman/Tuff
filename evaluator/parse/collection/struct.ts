import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { IdentifierToken, Token } from "../../../lexer/tokens.ts";
import type { Expr, FieldDeclaration, FieldInit, StructDeclaration, StructLiteralExpr } from "../../ast/ast.ts";
import { describeFound, MAX_NESTING, type Cursor, type ParseExpression } from "../base/cursor";
import { nestingError } from "../base/errors";
import { annotation } from "../types/annotation.ts";

/**
 * Reports whether the token at an index is a brace of the given character.
 * @param tokens The tokens.
 * @param index Index of the token to check.
 * @param brace The brace character.
 * @returns True if that token is the brace.
 */
function isBrace(tokens: Token[], index: number, brace: "{" | "}"): boolean {
  const token = tokens[index];
  return token?.kind === "brace" && token.brace === brace;
}

/**
 * Reports whether a name is followed by a brace and a field initialiser, `Name { field :`, which starts a struct literal.
 * A brace after a name on its own, as in `match x { ... }`, does not.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name starts a struct literal.
 */
export function startsStructLiteral(tokens: Token[], index: number): boolean {
  if (!isBrace(tokens, index + 1, "{")) return false;
  if (isBrace(tokens, index + 2, "}")) return true;
  return tokens[index + 2]?.kind === "identifier" && tokens[index + 3]?.kind === "colon";
}

/**
 * Parses one field of a struct declaration: an optional mut, the name, and the type after a colon.
 * @param cursor The read position, at the field.
 * @returns Ok with the field, or Err describing the failure.
 */
function fieldDeclaration(cursor: Cursor): Result<FieldDeclaration, TuffError> {
  const mutable = cursor.tokens[cursor.index]?.kind === "mut";
  if (mutable) cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: "Expected a field name in a struct declaration.",
      context: `${describeFound(nameToken)} where a field name should be`,
      why: "A struct declaration lists its fields by name, each followed by its type.",
      fix: "Write a field as name : Type, such as x : I32, with mut before the name if it may be assigned.",
    });
  }
  cursor.index++;
  const declared = annotation(cursor);
  if (!declared.ok) return declared;

  if (declared.value === undefined) {
    return invalidSource(cursor.tokens[cursor.index]?.position ?? cursor.sourceLength, {
      message: `Expected ":" and a type after the field "${nameToken.name}".`,
      context: `${describeFound(cursor.tokens[cursor.index])} where ":" should follow "${nameToken.name}"`,
      why: "Each field of a struct has a type, written after a colon.",
      fix: `Write a colon and the type, such as ${nameToken.name} : I32.`,
    });
  }
  return { ok: true, value: { name: nameToken.name, mutable, annotation: declared.value, position: nameToken.position } };
}

/**
 * Parses a struct declaration, `struct Name { field : Type, ... }`.
 * @param cursor The read position, at the struct keyword.
 * @returns Ok with the declaration, or Err describing the failure.
 */
export function structDeclaration(cursor: Cursor): Result<StructDeclaration, TuffError> {
  const keyword = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: 'Expected a name after "struct".',
      context: `${describeFound(nameToken)} where the struct's name should be`,
      why: "A struct declaration names the record type it declares.",
      fix: "Write a name after struct, such as struct Point { x : I32, y : I32 }.",
    });
  }

  if (!isBrace(cursor.tokens, cursor.index + 1, "{")) {
    return invalidSource(cursor.tokens[cursor.index + 1]?.position ?? cursor.sourceLength, {
      message: `Expected "{" after the struct name "${nameToken.name}".`,
      context: `${describeFound(cursor.tokens[cursor.index + 1])} where "{" should follow the name`,
      why: "The fields of a struct are listed inside braces.",
      fix: `Write "{" after the name, such as struct ${nameToken.name} { x : I32 }.`,
    });
  }
  cursor.index += 2;
  const fields = fieldList(cursor);
  if (!fields.ok) return fields;

  if (!isBrace(cursor.tokens, cursor.index, "}")) {
    return invalidSource(cursor.tokens[cursor.index]?.position ?? cursor.sourceLength, {
      message: `Expected "}" to close the struct "${nameToken.name}".`,
      context: `${describeFound(cursor.tokens[cursor.index])} where "}" should close the fields`,
      why: "The fields of a struct are enclosed in braces, so the closing brace is required after the last field.",
      fix: 'Write "}" after the last field, and separate fields with commas.',
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "struct", name: nameToken.name, fields: fields.value, position: keyword } };
}

/**
 * Parses the comma-separated fields of a struct declaration, up to but not including the closing brace.
 * @param cursor The read position, just past the opening brace.
 * @returns Ok with the fields, or Err describing the failure.
 */
function fieldList(cursor: Cursor): Result<FieldDeclaration[], TuffError> {
  const fields: FieldDeclaration[] = [];
  if (isBrace(cursor.tokens, cursor.index, "}")) return { ok: true, value: fields };

  for (;;) {
    const field = fieldDeclaration(cursor);
    if (!field.ok) return field;
    fields.push(field.value);
    if (cursor.tokens[cursor.index]?.kind !== "comma") return { ok: true, value: fields };
    cursor.index++;
  }
}

/**
 * Parses one field initialiser of a struct literal, `name : value`.
 * @param cursor The read position, at the field's name.
 * @param parseExpression Parses the value.
 * @returns Ok with the initialiser, or Err describing the failure.
 */
function fieldInit(cursor: Cursor, parseExpression: ParseExpression): Result<FieldInit, TuffError> {
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: "Expected a field name in a struct literal.",
      context: `${describeFound(nameToken)} where a field name should be`,
      why: "A struct literal gives each field a value by name.",
      fix: "Write each field as name : value, such as x : 3.",
    });
  }
  cursor.index += 2;
  const value = parseExpression(cursor);
  if (!value.ok) return value;
  return { ok: true, value: { name: nameToken.name, value: value.value, position: nameToken.position } };
}

/**
 * Parses a struct literal, `Name { field : value, ... }`, after the name has been read.
 * @param cursor The read position, at the struct's name.
 * @param nameToken The struct's name token.
 * @param parseExpression Parses each field value.
 * @returns Ok with the literal, or Err describing the failure.
 */
export function structLiteral(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression): Result<Expr, TuffError> {
  if (cursor.depth >= MAX_NESTING) return nestingError(nameToken.position);
  cursor.index += 2;
  cursor.depth++;
  const fields = fieldInits(cursor, parseExpression);
  cursor.depth--;
  if (!fields.ok) return fields;

  if (!isBrace(cursor.tokens, cursor.index, "}")) {
    return invalidSource(cursor.tokens[cursor.index]?.position ?? cursor.sourceLength, {
      message: `Expected "}" to close the struct literal "${nameToken.name}".`,
      context: `${describeFound(cursor.tokens[cursor.index])} where "}" should close the literal`,
      why: "A struct literal is enclosed in braces, so the closing brace is required after the last field.",
      fix: 'Write "}" after the last field, and separate fields with commas.',
    });
  }
  cursor.index++;
  const literal: StructLiteralExpr = { kind: "structLiteral", name: nameToken.name, fields: fields.value, position: nameToken.position };
  return { ok: true, value: literal };
}

/**
 * Parses the comma-separated field initialisers of a struct literal, up to but not including the closing brace. An empty
 * literal gives none, and validation reports any field it leaves out.
 * @param cursor The read position, just past the opening brace.
 * @param parseExpression Parses each field value.
 * @returns Ok with the initialisers, or Err describing the failure.
 */
function fieldInits(cursor: Cursor, parseExpression: ParseExpression): Result<FieldInit[], TuffError> {
  const fields: FieldInit[] = [];
  if (isBrace(cursor.tokens, cursor.index, "}")) return { ok: true, value: fields };

  for (;;) {
    const init = fieldInit(cursor, parseExpression);
    if (!init.ok) return init;
    fields.push(init.value);
    if (cursor.tokens[cursor.index]?.kind !== "comma") return { ok: true, value: fields };
    cursor.index++;
  }
}
