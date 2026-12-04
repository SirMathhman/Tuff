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
 * Builds the expression `name op operand` that a compound assignment assigns, so the assignment reads the name's current value.
 * @param nameToken The name being assigned to.
 * @param operator The compound operator.
 * @param position Zero-based source index of the operator.
 * @param operand The value combined.
 * @returns The chain expression.
 */
function compoundTo(nameToken: IdentifierToken, operator: "+" | "-" | "*" | "/", position: number, operand: Expr): Expr {
  return {
    kind: "chain",
    first: { kind: "name", name: nameToken.name, position: nameToken.position, scope: "visible" },
    links: [{ op: operator, position, operand }],
  };
}

/**
 * Parses one assignment `name = value;` or `name op= value;`. A compound assignment is stored as the expression `name op value`.
 * @param cursor The read position, at the name.
 * @param nameToken The identifier being assigned.
 * @param parseExpression Parses the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function assignment(cursor: Cursor, nameToken: IdentifierToken, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const next = cursor.tokens[cursor.index + 1];
  const compound = next?.kind === "compoundAssign";
  const compoundOp = compound ? next.op : "+";
  const operator = next?.position ?? nameToken.position;
  cursor.index += 2;
  const value = valueAndSemicolon(
    cursor,
    parseExpression,
    nameToken.name,
    compound
      ? `End the "${compoundOp}=" with ";", such as ${nameToken.name} ${compoundOp}= 1;.`
      : `End the assignment with ";", such as ${nameToken.name} = 1;.`,
  );
  if (!value.ok) return value;

  const stored = compound ? compoundTo(nameToken, compoundOp, operator, value.value) : value.value;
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
