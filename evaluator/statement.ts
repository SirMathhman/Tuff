import { type Result } from "../core/result.ts";
import { invalidSource, type TuffError } from "../core/tuff-error.ts";
import { type IdentifierToken } from "../lexer/tokenize.ts";
import { describeFound, isReference, lookup, type Cursor, type ParseExpression, type Scope, type Value } from "./cursor.ts";
import { reference, resolveReference } from "./reference.ts";

/**
 * Parses the value of a declaration or assignment and the semicolon that ends it.
 * @param cursor The read position, at the first token of the value.
 * @param parseValue Parses the value.
 * @param name The name being declared or assigned, for error messages.
 * @param fix How to end the statement, for the error message when the semicolon is missing.
 * @returns Ok with the value, or Err describing the failure.
 */
function valueAndSemicolon<T>(
  cursor: Cursor,
  parseValue: (cursor: Cursor) => Result<T, TuffError>,
  name: string,
  fix: string,
): Result<T, TuffError> {
  const value = parseValue(cursor);
  if (!value.ok) return value;

  const semicolon = cursor.tokens[cursor.index];

  if (semicolon?.kind !== "semicolon") {
    return invalidSource(
      semicolon?.position ?? cursor.sourceLength,
      `Expected ";" after the value of "${name}".`,
      fix,
    );
  }

  cursor.index++;
  return value;
}

/**
 * Parses a declared value: a reference if it starts with `&`, otherwise an expression.
 * @param cursor The read position, at the first token of the value.
 * @param parseExpression Parses an expression value.
 * @returns Ok with the value, or Err describing the failure.
 */
function declaredValue(cursor: Cursor, parseExpression: ParseExpression): Result<Value, TuffError> {
  if (cursor.tokens[cursor.index]?.kind === "ampersand") return reference(cursor);
  return parseExpression(cursor);
}

/**
 * Parses one let declaration, with an optional `mut`, and binds its name in the scope.
 * @param cursor The read position, at the let keyword.
 * @param scope The scope that receives the name.
 * @param parseExpression Parses the declared value.
 * @returns Ok when the declaration is valid, or Err describing the failure.
 */
function declaration(cursor: Cursor, scope: Scope, parseExpression: ParseExpression): Result<null, TuffError> {
  cursor.index++;
  const mutable = cursor.tokens[cursor.index]?.kind === "mut";
  if (mutable) cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      `Expected a name after "let", but found ${describeFound(nameToken)}.`,
      'Write a name made of letters, digits and underscores, not starting with a digit, between "let" and "=".',
    );
  }

  if (scope.has(nameToken.name)) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is already declared in this block.`,
      "Rename one of the declarations, or remove the duplicate.",
    );
  }

  cursor.index++;
  const equals = cursor.tokens[cursor.index];

  if (equals?.kind !== "equals") {
    return invalidSource(
      equals?.position ?? cursor.sourceLength,
      `Expected "=" after the name "${nameToken.name}".`,
      `Write "=" and a value after the name, such as let ${nameToken.name} = 1;.`,
    );
  }

  cursor.index++;
  const value = valueAndSemicolon(
    cursor,
    (c) => declaredValue(c, parseExpression),
    nameToken.name,
    `End the declaration with ";", such as let ${nameToken.name} = 1;.`,
  );
  if (!value.ok) return value;

  scope.set(nameToken.name, { value: value.value, mutable });
  return { ok: true, value: null };
}

/**
 * Parses one assignment `name = value;` and updates the binding it names.
 * @param cursor The read position, at the name.
 * @param nameToken The identifier being assigned.
 * @param parseExpression Parses the assigned value.
 * @returns Ok when the assignment is valid, or Err describing the failure.
 */
function assignment(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression): Result<null, TuffError> {
  const binding = lookup(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is not declared.`,
      `Declare it with "let mut ${nameToken.name} = ...;" in this block or an enclosing one before assigning to it.`,
    );
  }

  if (!binding.mutable) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is immutable, so it cannot be assigned.`,
      `Declare it with "let mut ${nameToken.name} = ...;" to allow assignment.`,
    );
  }

  const current = binding.value;

  if (isReference(current)) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" holds a reference, so a plain assignment cannot replace it with a value.`,
      `Assign through the reference with *${nameToken.name} = ...;, or declare a new name for the value.`,
    );
  }

  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    nameToken.name,
    `End the assignment with ";", such as ${nameToken.name} = 1;.`,
  );
  if (!value.ok) return value;

  if (typeof current !== typeof value.value) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" holds a ${typeof current}, so it cannot be assigned a ${typeof value.value}.`,
      `Assign a ${typeof current} to "${nameToken.name}", or declare a new name for the ${typeof value.value}.`,
    );
  }

  binding.value = value.value;
  return { ok: true, value: null };
}

/**
 * Parses one assignment through a mutable reference, `*name = value;`, and updates the referenced binding.
 * @param cursor The read position, at the star.
 * @param parseExpression Parses the assigned value.
 * @returns Ok when the assignment is valid, or Err describing the failure.
 */
function dereferenceAssignment(cursor: Cursor, parseExpression: ParseExpression): Result<null, TuffError> {
  cursor.index++;
  const resolved = resolveReference(cursor, "write");
  if (!resolved.ok) return resolved;

  const { token, reference: held } = resolved.value;
  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    token.name,
    `End the assignment with ";", such as *${token.name} = 1;.`,
  );
  if (!value.ok) return value;

  const target = held.target.value;

  if (isReference(target)) {
    return invalidSource(
      token.position,
      `Reference "${token.name}" points at another reference, so a value cannot be assigned through it.`,
      "Point the reference at a binding that holds a value.",
    );
  }

  if (typeof target !== typeof value.value) {
    return invalidSource(
      token.position,
      `Reference "${token.name}" points at a ${typeof target}, so it cannot be assigned a ${typeof value.value}.`,
      `Assign a ${typeof target} through "${token.name}", or point the reference at a ${typeof value.value}.`,
    );
  }

  held.target.value = value.value;
  return { ok: true, value: null };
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
 * @returns Ok when the statement is valid, or Err describing the failure.
 */
export function statement(cursor: Cursor, scope: Scope, parseExpression: ParseExpression): Result<null, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "identifier") return assignment(cursor, token, parseExpression);
  if (token?.kind === "op") return dereferenceAssignment(cursor, parseExpression);
  return declaration(cursor, scope, parseExpression);
}






