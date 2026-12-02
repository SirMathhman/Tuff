import { type Result } from "../core/result.ts";
import { invalidSource, type TuffError } from "../core/tuff-error.ts";
import type { IdentifierToken, Token } from "../lexer/tokenize.ts";
import { isCloser, lookup, type Cursor, type Reference, type Scope, type Value } from "./cursor.ts";

/** Parses one expression. Passed in so block does not import the expression parser. */
export type ParseExpression = (cursor: Cursor) => Result<number, TuffError>;

/**
 * Describes the token found where a declared name was expected.
 * @param token The token found, or undefined at the end of the source.
 * @returns A phrase naming the token for an error message.
 */
function describeFound(token: Token | undefined): string {
  if (token === undefined) return "the end of the source";
  if (token.kind === "let") return 'the keyword "let"';
  if (token.kind === "mut") return 'the keyword "mut"';
  if (token.kind === "equals") return 'the "="';
  if (token.kind === "semicolon") return 'the ";"';
  return "an operator, a number, or a bracket";
}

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
 * Parses `&name` or `&mut name` into a reference to the named binding.
 * @param cursor The read position, at the ampersand.
 * @returns Ok with the reference, or Err describing the failure.
 */
function reference(cursor: Cursor): Result<Reference, TuffError> {
  cursor.index++;
  const mutable = cursor.tokens[cursor.index]?.kind === "mut";
  if (mutable) cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      `Expected a name after "&", but found ${describeFound(nameToken)}.`,
      'Write "&" or "&mut" followed by a declared name, such as &x.',
    );
  }
  const binding = lookup(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is not declared.`,
      `Declare it with "let ${nameToken.name} = ...;" before referencing it.`,
    );
  }

  if (mutable && !binding.mutable) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is immutable, so it cannot be borrowed with &mut.`,
      `Declare it with "let mut ${nameToken.name} = ...;" to allow &mut.`,
    );
  }

  cursor.index++;
  return { ok: true, value: { target: binding, mutable } };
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

  if (typeof binding.value !== "number") {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" holds a reference, so a plain assignment cannot replace it with a number.`,
      `Assign through the reference with *${nameToken.name} = ...;, or declare a new name for the number.`,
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
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(
      nameToken?.position ?? cursor.sourceLength,
      `Expected a reference name after "*", but found ${describeFound(nameToken)}.`,
      'Write "*" followed by a name bound to a &mut reference, such as *y = 1;.',
    );
  }
  const binding = lookup(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" is not declared.`,
      `Declare it with "let ${nameToken.name} = &mut x;" before assigning through it.`,
    );
  }
  const held = binding.value;

  if (typeof held === "number") {
    return invalidSource(
      nameToken.position,
      `Name "${nameToken.name}" holds a number, not a reference, so "*" has nothing to assign through.`,
      `Assign to it directly, such as ${nameToken.name} = 1;, or bind it to a reference with let ${nameToken.name} = &mut x;.`,
    );
  }

  if (!held.mutable) {
    return invalidSource(
      nameToken.position,
      `Reference "${nameToken.name}" is shared (&), so it cannot be assigned through.`,
      `Create it with &mut, such as let ${nameToken.name} = &mut x;, where x is declared with let mut.`,
    );
  }

  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    nameToken.name,
    `End the assignment with ";", such as *${nameToken.name} = 1;.`,
  );
  if (!value.ok) return value;

  held.target.value = value.value;
  return { ok: true, value: null };
}

/**
 * Reports whether the next tokens start a statement: a let declaration, an assignment `name =`, or `*name =`.
 * @param cursor The read position.
 * @returns True if the next statement is a declaration or an assignment.
 */
function startsStatement(cursor: Cursor): boolean {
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
function statement(cursor: Cursor, scope: Scope, parseExpression: ParseExpression): Result<null, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "identifier") return assignment(cursor, token, parseExpression);
  if (token?.kind === "op") return dereferenceAssignment(cursor, parseExpression);
  return declaration(cursor, scope, parseExpression);
}

/**
 * Parses a body: zero or more statements, then a final expression that gives the body its value.
 * The body runs in a new scope that is popped once its final expression has parsed.
 * @param cursor The read position, at the first item of the body.
 * @param parseExpression Parses declared values and the final expression.
 * @param atEnd Reports whether a token ends the body: the closing brace of a block, or the end of the source.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
function body(
  cursor: Cursor,
  parseExpression: ParseExpression,
  atEnd: (token: Token | undefined) => boolean,
): Result<number, TuffError> {
  const scope: Scope = new Map();
  cursor.scopes.push(scope);

  while (startsStatement(cursor)) {
    const done = statement(cursor, scope, parseExpression);
    if (!done.ok) return done;
  }

  const next = cursor.tokens[cursor.index];

  if (atEnd(next)) {
    return invalidSource(
      next?.position ?? cursor.sourceLength,
      "This body ends without a final expression, so it has no value.",
      "Add an expression as the last item, such as a number or a name declared with let.",
    );
  }

  const result = parseExpression(cursor);
  if (!result.ok) return result;
  cursor.scopes.pop();

  const after = cursor.tokens[cursor.index];

  if (after?.kind === "semicolon") {
    return invalidSource(
      after.position,
      'Only let declarations and assignments may come before the final expression, so ";" cannot follow an expression here.',
      'Remove the expression, or declare it with "let name = ...;".',
    );
  }
  return result;
}

/**
 * Parses a braced block: zero or more statements, then a final expression that gives the block its value.
 * @param cursor The read position, just past the opening brace.
 * @param parseExpression Parses declared values and the final expression.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
export function block(cursor: Cursor, parseExpression: ParseExpression): Result<number, TuffError> {
  return body(cursor, parseExpression, (token) => isCloser(token, "}"));
}

/**
 * Parses a whole program: zero or more statements, then a final expression that gives the program its value.
 * @param cursor The read position, at the start of the source.
 * @param parseExpression Parses declared values and the final expression.
 * @returns Ok with the final expression's value, or Err describing the failure.
 */
export function program(cursor: Cursor, parseExpression: ParseExpression): Result<number, TuffError> {
  return body(cursor, parseExpression, (token) => token === undefined);
}
