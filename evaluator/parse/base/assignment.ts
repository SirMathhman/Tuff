import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { IdentifierToken } from "../../../lexer/tokens";
import type { Expr, Statement } from "../../ast/ast";
import { describeFound, type Cursor, type ParseExpression } from "./cursor";
import { referenceName } from "./reference";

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
 * Builds the expression `name + operand` that a `+=` assigns, so the assignment reads the name's current value.
 * @param nameToken The name being added to.
 * @param operator Zero-based source index of the plus sign.
 * @param operand The value added.
 * @returns The chain expression.
 */
function addedTo(nameToken: IdentifierToken, operator: number, operand: Expr): Expr {
  return {
    kind: "chain",
    first: { kind: "name", name: nameToken.name, position: nameToken.position, scope: "visible" },
    links: [{ op: "+", position: operator, operand }],
  };
}

/**
 * Parses one assignment `name = value;` or `name += value;`. A `+=` is stored as the expression `name + value`.
 * @param cursor The read position, at the name.
 * @param nameToken The identifier being assigned.
 * @param parseExpression Parses the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function assignment(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression): Result<Statement, TuffError> {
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
  if (!value.ok) return value;

  const stored = compound ? addedTo(nameToken, operator, value.value) : value.value;
  return { ok: true, value: { kind: "assign", name: nameToken.name, value: stored, compound, position: nameToken.position } };
}

/**
 * Parses one assignment through a reference, `*name = value;`.
 * @param cursor The read position, at the star.
 * @param parseExpression Parses the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function dereferenceAssignment(cursor: Cursor, parseExpression: ParseExpression): Result<Statement, TuffError> {
  cursor.index++;
  const nameToken = referenceName(cursor, false);
  if (!nameToken.ok) return nameToken;
  const { name, position } = nameToken.value;

  cursor.index += 2;
  const value = valueAndSemicolon(cursor, parseExpression, name, `End the assignment with ";", such as *${name} = 1;.`);
  if (!value.ok) return value;
  return { ok: true, value: { kind: "assignThrough", name, value: value.value, position } };
}
