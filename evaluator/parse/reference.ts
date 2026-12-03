import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { IdentifierToken } from "../../lexer/tokens.ts";
import type { Expr, RefExpr } from "../ast/ast.ts";
import { describeFound, type Cursor } from "./cursor.ts";

/**
 * Parses `&name` or `&mut name` into a reference. Whether the name is declared is checked later.
 * @param cursor The read position, at the ampersand.
 * @returns Ok with the reference, or Err if no name follows.
 */
export function reference(cursor: Cursor): Result<RefExpr, TuffError> {
  const ampersand = cursor.tokens[cursor.index];
  cursor.index++;
  const mutable = cursor.tokens[cursor.index]?.kind === "mut";
  if (mutable) cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: 'Expected a name after "&".',
      context: `${describeFound(nameToken)} where a name should follow the reference`,
      why: "A reference must name the binding it points at.",
      fix: 'Write "&" or "&mut" followed by a declared name, such as &x.',
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "ref", name: nameToken.name, mutable, position: ampersand?.position ?? nameToken.position } };
}

/**
 * Reads the name that must follow a `*`.
 * Does not move the cursor.
 * @param cursor The read position, at the name after the star.
 * @param reading True for a read (`*name`), false for a write (`*name = ...;`), for the error message.
 * @returns Ok with the name token, or Err if the token is not a name.
 */
export function referenceName(cursor: Cursor, reading: boolean): Result<IdentifierToken, TuffError> {
  const token = cursor.tokens[cursor.index];
  if (token?.kind === "identifier") return { ok: true, value: token };

  return invalidSource(token?.position ?? cursor.sourceLength, {
    message: 'Expected a reference name after "*".',
    context: `${describeFound(token)} where a name should follow the "*"`,
    why: "The star reads or writes through a reference, so it must name the reference.",
    fix: reading
      ? 'Write "*" followed by a name bound to a reference, such as *r.'
      : 'Write "*" followed by a name bound to a &mut reference, such as *r = 1;.',
  });
}

/**
 * Parses `*name`, which reads the scalar that a reference points at.
 * @param cursor The read position, at the star.
 * @returns Ok with the dereference, or Err if no name follows the star.
 */
export function dereference(cursor: Cursor): Result<Expr, TuffError> {
  cursor.index++;
  const nameToken = referenceName(cursor, true);
  if (!nameToken.ok) return nameToken;
  cursor.index++;
  return { ok: true, value: { kind: "deref", name: nameToken.value.name, position: nameToken.value.position } };
}
