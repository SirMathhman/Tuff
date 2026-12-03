import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { IfToken } from "../../lexer/tokenize.ts";
import type { BlockStatement, Statement } from "../ast/ast.ts";
import {
  describeFound,
  isCloser,
  MAX_NESTING,
  type Cursor,
  type ParseExpression,
  type StaticScope,
  type Typed,
} from "./cursor.ts";
import { condition, expectElse, whileStatement } from "./conditional.ts";
import { reference, type ParsedReference } from "./reference.ts";
import { assignment, dereferenceAssignment, valueAndSemicolon } from "./assignment.ts";
import { nestingError } from "./errors.ts";
import { ifShape, startsBlockStatement } from "./lookahead/shape.ts";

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
 * Parses one statement: a let declaration, an assignment, a block statement or an if statement.
 * @param cursor The read position, at the start of the statement.
 * @param scope The scope that receives a declared name.
 * @param parseExpression Parses declared and assigned values.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function statement(cursor: Cursor, scope: StaticScope, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "identifier") return assignment(cursor, token, parseExpression);
  if (token?.kind === "op") return dereferenceAssignment(cursor, parseExpression);
  if (token?.kind === "brace") return blockStatement(cursor, parseExpression);
  if (token?.kind === "if") return ifStatement(cursor, token, parseExpression);
  if (token?.kind === "while") return whileStatement(cursor, token, parseExpression, (c) => blockStatement(c, parseExpression));
  return declaration(cursor, scope, parseExpression);
}

/**
 * Parses the statements at the start of a body, stopping at the first token that cannot start a statement.
 * Shared by blocks, bodies of blocks and the program, so each has one definition of a statement run.
 * @param cursor The read position, at the first item of the body.
 * @param scope The body's scope, which receives declared names.
 * @param parseExpression Parses declared, assigned and trailing values.
 * @returns Ok with the statements in source order, or Err describing the failure.
 */
export function parseStatements(
  cursor: Cursor,
  scope: StaticScope,
  parseExpression: ParseExpression,
): Result<Statement[], TuffError> {
  const statements: Statement[] = [];

  while (startsStatement(cursor)) {
    const done = statement(cursor, scope, parseExpression);
    if (!done.ok) return done;
    statements.push(done.value);
  }
  return { ok: true, value: statements };
}

/**
 * Parses a block statement: braces around statements only. It runs in its own scope and produces no value.
 * @param cursor The read position, at the opening brace.
 * @param parseExpression Parses declared, assigned and trailing values.
 * @returns Ok with the block statement, or Err describing the failure.
 */
function blockStatement(cursor: Cursor, parseExpression: ParseExpression): Result<BlockStatement, TuffError> {
  const open = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  if (cursor.depth >= MAX_NESTING) return nestingError(open);
  cursor.index++;
  cursor.depth++;
  const scope: StaticScope = new Map();
  cursor.scopes.push(scope);

  const parsed = parseStatements(cursor, scope, parseExpression);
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
  cursor.scopes.pop();
  return { ok: true, value: { kind: "block", statements, position: open } };
}

/**
 * Parses an `if` statement whose two branches are statement blocks. It runs one block and produces no value.
 * @param cursor The read position, at the `if` keyword.
 * @param token The `if` keyword token.
 * @param parseExpression Parses the condition and the statements inside the blocks.
 * @returns Ok with the if statement, or Err if its branches are mixed or malformed.
 */
function ifStatement(cursor: Cursor, token: IfToken, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const shape = ifShape(cursor.tokens, cursor.index);

  if (shape === "elseIf") {
    return invalidSource(token.position, {
      message: 'An "else if" chain cannot be a statement.',
      context: `the "if" at position ${token.position}, whose else branch is another "if"`,
      why: "A statement if needs both branches to be statement blocks, and an else if makes its else branch an if.",
      fix: 'Write the else branch as a block in braces that ends with ";", such as else { x = 2; }.',
    });
  }

  if (shape === "mixed") {
    return invalidSource(token.position, {
      message: 'The branches of "if" mix a statement block with an expression.',
      context: `the "if" at position ${token.position}, whose branches are a statement block and an expression`,
      why: "An if used as a statement produces no value, so an expression branch would have its value thrown away.",
      fix: 'Make both branches statement blocks that end with ";", or make both branches expressions without a block statement.',
    });
  }
  cursor.index++;
  const test = condition(cursor, token, parseExpression);
  if (!test.ok) return test;

  const then = blockStatement(cursor, parseExpression);
  if (!then.ok) return then;

  const elseCheck = expectElse(cursor, token);
  if (!elseCheck.ok) return elseCheck;

  const otherwise = blockStatement(cursor, parseExpression);
  if (!otherwise.ok) return otherwise;

  return {
    ok: true,
    value: {
      kind: "if",
      condition: test.value.expr,
      then: then.value,
      otherwise: otherwise.value,
      position: token.position,
    },
  };
}
