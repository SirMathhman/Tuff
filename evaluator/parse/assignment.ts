import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import { type IdentifierToken } from "../../lexer/tokenize.ts";
import type { Expr, Statement } from "../ast/ast.ts";
import { describeFound, lookupStatic, type Cursor, type ParseExpression, type Typed } from "./cursor.ts";
import { resolveReference } from "./reference.ts";


/**
 * Parses the value of a declaration or assignment and the semicolon that ends it.
 * @param cursor The read position, at the first token of the value.
 * @param parseValue Parses the value.
 * @param name The name being declared or assigned, for error messages.
 * @param fix How to end the statement, for the error message when the semicolon is missing.
 * @returns Ok with the value, or Err describing the failure.
 */
export function valueAndSemicolon<T>(
  cursor: Cursor,
  parseValue: (cursor: Cursor) => Result<T, TuffError>,
  name: string,
  fix: string,
): Result<T, TuffError> {
  const value = parseValue(cursor);
  if (!value.ok) return value;

  const semicolon = cursor.tokens[cursor.index];

  if (semicolon?.kind !== "semicolon") {
    return invalidSource(semicolon?.position ?? cursor.sourceLength, {
      message: `Expected ";" after the value of "${name}".`,
      context: `${describeFound(semicolon)} where the statement should end`,
      why: "Each declaration and assignment ends with a semicolon, so the next statement can begin.",
      fix,
    });
  }

  cursor.index++;
  return value;
}

/**
 * Parses one assignment `name = value;` to a let mut binding.
 * @param cursor The read position, at the name.
 * @param nameToken The identifier being assigned.
 * @param parseExpression Parses the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function assignment(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const binding = lookupStatic(cursor.scopes, nameToken.name);

  if (binding === undefined) {
    return invalidSource(nameToken.position, {
      message: `Name "${nameToken.name}" is not declared.`,
      context: `the assignment to "${nameToken.name}" at position ${nameToken.position}`,
      why: "Only a name that a let declaration has bound can be assigned.",
      fix: `Declare it with "let mut ${nameToken.name} = ...;" in this block or an enclosing one before assigning to it.`,
    });
  }

  if (!binding.mutable) {
    return invalidSource(nameToken.position, {
      message: `Name "${nameToken.name}" is immutable, so it cannot be assigned.`,
      context: `the assignment to "${nameToken.name}" at position ${nameToken.position}`,
      why: "Only a let mut binding may change after its declaration.",
      fix: `Declare it with "let mut ${nameToken.name} = ...;" to allow assignment.`,
    });
  }

  if (binding.kind === "reference") {
    return invalidSource(nameToken.position, {
      message: `Name "${nameToken.name}" holds a reference, so a plain assignment cannot replace it with a value.`,
      context: `the assignment to "${nameToken.name}" at position ${nameToken.position}`,
      why: "Assigning to the name would replace the reference, which is not allowed; the reference's target is changed through *.",
      fix: `Assign through the reference with *${nameToken.name} = ...;, or declare a new name for the value.`,
    });
  }

  if (cursor.tokens[cursor.index + 1]?.kind === "compoundAssign" && binding.type !== "number") {
    return compoundOfBoolean(nameToken);
  }

  const value = assignedValue(cursor, nameToken, parseExpression);
  if (!value.ok) return value;

  if (binding.type !== value.value.type) {
    return invalidSource(nameToken.position, {
      message: `Name "${nameToken.name}" holds a ${binding.type}, so it cannot be assigned a ${value.value.type}.`,
      context: `the assignment to "${nameToken.name}" at position ${nameToken.position}`,
      why: "A name's type is fixed by its declaration, so an assignment must supply the same type.",
      fix: `Assign a ${binding.type} to "${nameToken.name}", or declare a new name for the ${value.value.type}.`,
    });
  }
  return { ok: true, value: { kind: "assign", name: nameToken.name, value: value.value.expr, position: nameToken.position } };
}

/**
 * Parses the `=` or `+=` and the value of an assignment. A `+=` yields the expression `name + value`.
 * @param cursor The read position, at the name.
 * @param nameToken The identifier being assigned.
 * @param parseExpression Parses the assigned value.
 * @returns Ok with the typed value, or Err describing the failure.
 */
function assignedValue(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression): Result<Typed, TuffError> {
  const compound = cursor.tokens[cursor.index + 1]?.kind === "compoundAssign";
  const operator = cursor.tokens[cursor.index + 1]?.position ?? nameToken.position;
  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    nameToken.name,
    compound
      ? `End the "+=" with ";", such as ${nameToken.name} += 1;.`
      : `End the assignment with ";", such as ${nameToken.name} = 1;.`,
  );
  if (!value.ok || !compound) return value;
  if (value.value.type !== "number") return compoundOfNonNumber(nameToken);
  return { ok: true, value: { expr: addedTo(nameToken, operator, value.value.expr), type: value.value.type } };
}

/**
 * Builds the expression `name + operand` that a `+=` assigns, so the assignment reads the name's current value.
 * @param nameToken The name being added to.
 * @param operator Zero-based source index of the plus sign.
 * @param operand The value added.
 * @returns The chain expression.
 */
function addedTo(nameToken: IdentifierToken, operator: number, operand: Expr): Expr {
  return {
    kind: "chain",
    first: { kind: "name", name: nameToken.name, position: nameToken.position },
    links: [{ op: "+", position: operator, operand }],
  };
}

/**
 * Reports `+=` whose value is a boolean, since only a number can be added.
 * @param nameToken The name being added to.
 * @returns A failed Result describing the error.
 */
function compoundOfNonNumber(nameToken: IdentifierToken): Result<never, TuffError> {
  return invalidSource(nameToken.position, {
    message: `"+=" on "${nameToken.name}" adds a boolean, but it can only add a number.`,
    context: `the "+=" on "${nameToken.name}" at position ${nameToken.position}`,
    why: '"+=" adds its value to the name, so the value after it must be a number.',
    fix: `Write a number after "${nameToken.name} +=", such as ${nameToken.name} += 1;.`,
  });
}

/**
 * Reports `+=` on a name that holds a boolean, since only numbers can be added to.
 * @param nameToken The name that holds the boolean.
 * @returns A failed Result describing the error.
 */
function compoundOfBoolean(nameToken: IdentifierToken): Result<never, TuffError> {
  return invalidSource(nameToken.position, {
    message: `Name "${nameToken.name}" holds a boolean, so "+=" cannot add to it.`,
    context: `the "+=" on "${nameToken.name}" at position ${nameToken.position}`,
    why: '"+=" adds a number to the name, and a boolean is not a number.',
    fix: `Assign a boolean with "${nameToken.name} = ...;", or use "+=" only on a name that holds a number.`,
  });
}

/**
 * Parses one assignment through a mutable reference, `*name = value;`.
 * @param cursor The read position, at the star.
 * @param parseExpression Parses the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function dereferenceAssignment(cursor: Cursor, parseExpression: ParseExpression): Result<Statement, TuffError> {
  cursor.index++;
  const resolved = resolveReference(cursor, "write");
  if (!resolved.ok) return resolved;

  const { token, binding } = resolved.value;
  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    token.name,
    `End the assignment with ";", such as *${token.name} = 1;.`,
  );
  if (!value.ok) return value;

  const target = binding.target;

  if (target.kind === "reference") {
    return invalidSource(token.position, {
      message: `Reference "${token.name}" points at another reference, so a value cannot be assigned through it.`,
      context: `the assignment "*${token.name} = ..." at position ${token.position}`,
      why: "Writing through a reference changes a value, and a reference is not a value.",
      fix: "Point the reference at a binding that holds a value.",
    });
  }

  if (target.type !== value.value.type) {
    return invalidSource(token.position, {
      message: `Reference "${token.name}" points at a ${target.type}, so it cannot be assigned a ${value.value.type}.`,
      context: `the assignment "*${token.name} = ..." at position ${token.position}`,
      why: "The target keeps the type of its declaration, so the assigned value must match it.",
      fix: `Assign a ${target.type} through "${token.name}", or point the reference at a ${value.value.type}.`,
    });
  }
  return { ok: true, value: { kind: "assignThrough", name: token.name, value: value.value.expr, position: token.position } };
}


