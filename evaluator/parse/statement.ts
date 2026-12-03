import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { BlockStatement, DeclaredType, Expr, RefExpr, Statement, TypeAnnotation } from "../ast/ast.ts";
import { isNumType } from "../ast/numeric.ts";
import { describeFound, isCloser, MAX_NESTING, type Cursor, type ParseExpression } from "./cursor.ts";
import { whileStatement, ifStatement } from "./conditional.ts";
import { reference } from "./reference.ts";
import { assignment, dereferenceAssignment, valueAndSemicolon } from "./assignment.ts";
import { nestingError } from "./errors.ts";
import { ifShape, startsBlockStatement } from "./lookahead/shape.ts";

/** The `let`, optional `mut`, name, and name position at the start of a declaration. */
interface DeclarationHead {
  /** The declared name. */
  name: string;
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Zero-based source index of the let keyword. */
  position: number;
  /** Zero-based source index of the declared name. */
  namePosition: number;
}

/**
 * Parses the parts of a declaration before its `=`: the let keyword, an optional mut, and the name.
 * @param cursor The read position, at the let keyword.
 * @returns Ok with the declaration head, or Err if the name is missing or invalid.
 */
function declarationHead(cursor: Cursor): Result<DeclarationHead, TuffError> {
  const position = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  cursor.index++;
  const mutable = cursor.tokens[cursor.index]?.kind === "mut";
  if (mutable) cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: 'Expected a name after "let".',
      context: `${describeFound(nameToken)} where a name should follow "let"`,
      why: "A declaration binds a name, and only a name made of letters, digits and underscores can be bound.",
      fix: 'Write a name made of letters, digits and underscores, not starting with a digit, between "let" and "=".',
    });
  }
  cursor.index++;
  return { ok: true, value: { name: nameToken.name, mutable, position, namePosition: nameToken.position } };
}

/**
 * Reports whether a name is a type a declaration may name: a number type, or Bool.
 * @param name The name as written in source.
 * @returns True if the name is a declared type.
 */
function isDeclaredType(name: string): name is DeclaredType {
  return name === "Bool" || isNumType(name);
}

/**
 * Parses an optional type annotation, a colon followed by a type name, which sits between a declared name and its `=`.
 * @param cursor The read position, after the declared name.
 * @returns Ok with the annotation, or undefined if there is no colon, or Err if the name after the colon is not a type.
 */
function annotation(cursor: Cursor): Result<TypeAnnotation | undefined, TuffError> {
  if (cursor.tokens[cursor.index]?.kind !== "colon") return { ok: true, value: undefined };
  cursor.index++;
  const typeToken = cursor.tokens[cursor.index];

  if (typeToken?.kind !== "identifier" || !isDeclaredType(typeToken.name)) {
    return invalidSource(typeToken?.position ?? cursor.sourceLength, {
      message: 'Expected a type after ":", such as U8 or Bool.',
      context: `${describeFound(typeToken)} where a type should follow ":"`,
      why: "A type annotation names a number type or Bool, and no other name is a type.",
      fix: "Write a number type (Int, U8, U16, U32, U64, I8, I16, I32 or I64) or Bool after the colon.",
    });
  }
  cursor.index++;
  return { ok: true, value: { type: typeToken.name, position: typeToken.position } };
}

/**
 * Parses a declared value: a reference if it starts with `&`, otherwise an expression.
 * @param cursor The read position, at the first token of the value.
 * @param parseExpression Parses an expression value.
 * @returns Ok with the value, or Err describing the failure.
 */
function declaredValue(cursor: Cursor, parseExpression: ParseExpression): Result<Expr | RefExpr, TuffError> {
  if (cursor.tokens[cursor.index]?.kind === "ampersand") return reference(cursor);
  return parseExpression(cursor);
}

/**
 * Parses one let declaration, with an optional `mut`.
 * @param cursor The read position, at the let keyword.
 * @param parseExpression Parses the declared value.
 * @returns Ok with the statement, or Err describing the failure.
 */
function declaration(cursor: Cursor, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const head = declarationHead(cursor);
  if (!head.ok) return head;
  const { name, mutable, position, namePosition } = head.value;
  const declared = annotation(cursor);
  if (!declared.ok) return declared;
  const equals = cursor.tokens[cursor.index];

  if (equals?.kind !== "equals") {
    return invalidSource(equals?.position ?? cursor.sourceLength, {
      message: `Expected "=" after the name "${name}".`,
      context: `${describeFound(equals)} where "=" should follow "${name}"`,
      why: "A declaration gives its name a value with =, and the value cannot be bound without it.",
      fix: `Write "=" and a value after the name, such as let ${name} = 1;.`,
    });
  }

  cursor.index++;
  const value = valueAndSemicolon(
    cursor,
    (c) => declaredValue(c, parseExpression),
    name,
    `End the declaration with ";", such as let ${name} = 1;.`,
  );
  if (!value.ok) return value;
  return { ok: true, value: { kind: "let", name, value: value.value, mutable, position, namePosition, annotation: declared.value } };
}

/**
 * Reports whether the next tokens start a statement: a let declaration, an assignment `name =`, `*name =`,
 * a block statement, or an if whose branches are statement blocks.
 * @param cursor The read position.
 * @returns True if the next statement is a declaration, an assignment, a block or an if statement.
 */
export function startsStatement(cursor: Cursor): boolean {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "let") return true;
  const next = cursor.tokens[cursor.index + 1];
  if (token?.kind === "identifier") return next?.kind === "equals" || next?.kind === "compoundAssign";

  if (token?.kind === "op" && token.op === "*" && next?.kind === "identifier") {
    return cursor.tokens[cursor.index + 2]?.kind === "equals";
  }
  if (token?.kind === "brace" && token.brace === "{") return startsBlockStatement(cursor);
  if (token?.kind === "if") return ifShape(cursor.tokens, cursor.index) !== "expression";
  if (token?.kind === "while") return true;
  return false;
}

/**
 * Parses one statement: a let declaration, an assignment, a block statement, an if statement or a while loop.
 * @param cursor The read position, at the start of the statement.
 * @param parseExpression Parses declared and assigned values.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function statement(cursor: Cursor, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "identifier") return assignment(cursor, token, parseExpression);
  if (token?.kind === "op") return dereferenceAssignment(cursor, parseExpression);
  if (token?.kind === "brace") return blockStatement(cursor, parseExpression);
  if (token?.kind === "if") return ifStatement(cursor, token, parseExpression, (c) => blockStatement(c, parseExpression));
  if (token?.kind === "while") return whileStatement(cursor, token, parseExpression, (c) => blockStatement(c, parseExpression));
  return declaration(cursor, parseExpression);
}

/**
 * Parses the statements at the start of a body, stopping at the first token that cannot start a statement.
 * Shared by blocks, bodies of blocks and the program, so each has one definition of a statement run.
 * @param cursor The read position, at the first item of the body.
 * @param parseExpression Parses declared, assigned and trailing values.
 * @returns Ok with the statements in source order, or Err describing the failure.
 */
export function parseStatements(cursor: Cursor, parseExpression: ParseExpression): Result<Statement[], TuffError> {
  const statements: Statement[] = [];

  while (startsStatement(cursor)) {
    const done = statement(cursor, parseExpression);
    if (!done.ok) return done;
    statements.push(done.value);
  }
  return { ok: true, value: statements };
}

/**
 * Parses a block statement: braces around statements only. It produces no value.
 * @param cursor The read position, at the opening brace.
 * @param parseExpression Parses declared, assigned and trailing values.
 * @returns Ok with the block statement, or Err describing the failure.
 */
function blockStatement(cursor: Cursor, parseExpression: ParseExpression): Result<BlockStatement, TuffError> {
  const open = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  if (cursor.depth >= MAX_NESTING) return nestingError(open);
  cursor.index++;
  cursor.depth++;

  const parsed = parseStatements(cursor, parseExpression);
  if (!parsed.ok) return parsed;
  const statements = parsed.value;

  if (!isCloser(cursor.tokens[cursor.index], "}")) {
    const last = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
    const trailing = parseExpression(cursor);
    if (!trailing.ok) return trailing;
    return invalidSource(last, {
      message: "A block that is a statement ends with an expression.",
      context: `the expression at position ${last}`,
      why: "A block used as a statement produces no value, so a final expression inside it would have nowhere to go.",
      fix: 'Remove the expression, or declare it with "let name = ...;" inside the block.',
    });
  }
  cursor.index++;
  cursor.depth--;
  return { ok: true, value: { kind: "block", statements, position: open } };
}
