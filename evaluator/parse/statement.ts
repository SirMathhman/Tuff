import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { Statement } from "../ast/ast.ts";
import {
  describeFound,
  type Cursor,
  type ParseExpression,
  type StaticScope,
  type Typed,
} from "./cursor.ts";
import { reference, type ParsedReference } from "./reference.ts";
import { assignment, dereferenceAssignment, valueAndSemicolon } from "./assignment.ts";

/** A declared value that is a scalar expression. */
interface ScalarDeclared {
  /** Discriminant for scalar values. */
  kind: "scalar";
  /** The typed expression. */
  typed: Typed;
}

/** A declared value that is a reference. */
interface ReferenceDeclared {
  /** Discriminant for reference values. */
  kind: "reference";
  /** The parsed reference. */
  ref: ParsedReference;
}

/** The value of a declaration: a scalar expression, or a reference. */
type Declared = ScalarDeclared | ReferenceDeclared;

/** The `let`, optional `mut`, and name at the start of a declaration. */
interface DeclarationHead {
  /** The declared name. */
  name: string;
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Zero-based source index of the let keyword. */
  position: number;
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
  return { ok: true, value: { name: nameToken.name, mutable, position } };
}

/**
 * Parses a declared value: a reference if it starts with `&`, otherwise an expression.
 * @param cursor The read position, at the first token of the value.
 * @param parseExpression Parses an expression value.
 * @returns Ok with the value, or Err describing the failure.
 */
function declaredValue(cursor: Cursor, parseExpression: ParseExpression): Result<Declared, TuffError> {
  if (cursor.tokens[cursor.index]?.kind === "ampersand") {
    const ref = reference(cursor);
    if (!ref.ok) return ref;
    return { ok: true, value: { kind: "reference", ref: ref.value } };
  }
  const typed = parseExpression(cursor);
  if (!typed.ok) return typed;
  return { ok: true, value: { kind: "scalar", typed: typed.value } };
}

/**
 * Binds a declared name in the scope and builds the let statement for it.
 * @param scope The scope that receives the name.
 * @param head The declaration's let keyword, mut flag and name.
 * @param value The declared value.
 * @returns The let statement.
 */
function bindDeclared(scope: StaticScope, head: DeclarationHead, value: Declared): Statement {
  if (value.kind === "scalar") {
    scope.set(head.name, { kind: "scalar", mutable: head.mutable, type: value.typed.type });
    return { kind: "let", name: head.name, value: value.typed.expr, position: head.position };
  }
  scope.set(head.name, {
    kind: "reference",
    mutable: head.mutable,
    refMutable: value.ref.expr.mutable,
    target: value.ref.target,
  });
  return { kind: "let", name: head.name, value: value.ref.expr, position: head.position };
}

/**
 * Parses one let declaration, with an optional `mut`, and binds its name in the scope.
 * @param cursor The read position, at the let keyword.
 * @param scope The scope that receives the name.
 * @param parseExpression Parses the declared value.
 * @returns Ok with the statement, or Err describing the failure.
 */
function declaration(cursor: Cursor, scope: StaticScope, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const head = declarationHead(cursor);
  if (!head.ok) return head;
  const { name } = head.value;

  if (scope.has(name)) {
    return invalidSource(cursor.tokens[cursor.index - 1]?.position ?? cursor.sourceLength, {
      message: `Name "${name}" is already declared in this block.`,
      context: `the second declaration of "${name}"`,
      why: "A block binds each name once, so a second let would make the first one unreachable.",
      fix: "Rename one of the declarations, or remove the duplicate.",
    });
  }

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
  const declared = valueAndSemicolon(
    cursor,
    (c) => declaredValue(c, parseExpression),
    name,
    `End the declaration with ";", such as let ${name} = 1;.`,
  );
  if (!declared.ok) return declared;
  return { ok: true, value: bindDeclared(scope, head.value, declared.value) };
}

/**
 * Reports whether the next tokens start a statement: a let declaration, an assignment `name =`, or `*name =`.
 * @param cursor The read position.
 * @returns True if the next statement is a declaration or an assignment.
 */
export function startsStatement(cursor: Cursor): boolean {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "let") return true;
  const next = cursor.tokens[cursor.index + 1];
  if (token?.kind === "identifier") return next?.kind === "equals";

  if (token?.kind === "op" && token.op === "*" && next?.kind === "identifier") {
    return cursor.tokens[cursor.index + 2]?.kind === "equals";
  }
  return false;
}

/**
 * Parses one statement: a let declaration or an assignment.
 * @param cursor The read position, at the start of the statement.
 * @param scope The scope that receives a declared name.
 * @param parseExpression Parses declared and assigned values.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function statement(cursor: Cursor, scope: StaticScope, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "identifier") return assignment(cursor, token, parseExpression);
  if (token?.kind === "op") return dereferenceAssignment(cursor, parseExpression);
  return declaration(cursor, scope, parseExpression);
}
