import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { IdentifierToken } from "../../../lexer/tokens.ts";
import type { AssignPlaceStatement, Statement } from "../../ast/ast.ts";
import { valueAndSemicolon } from "../base/assignment";
import { type Cursor, type ParseExpression } from "../base/cursor";
import { accessChain } from "./access.ts";

/**
 * Parses one assignment to a field or element, `name.field = value;` or `name[index] = value;`.
 * @param cursor The read position, at the name.
 * @param token The name's token.
 * @param parseExpression Parses indexes and the assigned value.
 * @returns Ok with the statement, or Err describing the failure.
 */
export function placeAssignment(cursor: Cursor, token: IdentifierToken, parseExpression: ParseExpression): Result<Statement, TuffError> {
  const target = accessChain(cursor, token, parseExpression);
  if (!target.ok) return target;

  if (target.value.kind !== "field" && target.value.kind !== "index") {
    return invalidSource(token.position, {
      message: `"${token.name}" is not a field or an element, so it cannot be assigned like one.`,
      context: `the assignment at position ${token.position}`,
      why: "Only a field or an element of a struct or array can be assigned through a place like this.",
      fix: `Assign to "${token.name}" directly, such as ${token.name} = 1;.`,
    });
  }

  const operator = cursor.tokens[cursor.index];

  if (operator?.kind === "compoundAssign") {
    return invalidSource(operator.position, {
      message: `"+=" works only on a name, but this assignment is to a field or an element.`,
      context: `the "+=" at position ${operator.position}`,
      why: "A compound assignment adds to a name that holds a number, and fields and elements are assigned with = only.",
      fix: `Write the sum with =, such as ${token.name}.x = ${token.name}.x + 1;.`,
    });
  }

  cursor.index++;
  const value = valueAndSemicolon(cursor, parseExpression, token.name, `End the assignment with ";", such as ${token.name}.x = 1;.`);
  if (!value.ok) return value;
  const statement: AssignPlaceStatement = { kind: "assignPlace", target: target.value, value: value.value, position: token.position };
  return { ok: true, value: statement };
}
