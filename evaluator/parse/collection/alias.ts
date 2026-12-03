import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { TypeAliasNode } from "../../ast/statement-nodes.ts";
import { describeFound, type Cursor } from "../base/cursor";
import { valueType } from "../types/annotation";

/**
 * Parses a type alias, `type Name = Type;`, which gives a declared type a second name in the block it sits in.
 * @param cursor The read position, at the type keyword.
 * @returns Ok with the alias, or Err describing the failure.
 */
export function typeAliasDeclaration(cursor: Cursor): Result<TypeAliasNode, TuffError> {
  const keyword = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: 'Expected a name after "type".',
      context: `${describeFound(nameToken)} where the alias's name should be`,
      why: "A type alias gives a name to the type that follows the equals sign.",
      fix: "Write a name after type, such as type Foo = I32;.",
    });
  }
  cursor.index++;
  const equals = cursor.tokens[cursor.index];

  if (equals?.kind !== "equals") {
    return invalidSource(equals?.position ?? cursor.sourceLength, {
      message: `Expected "=" after the name "${nameToken.name}".`,
      context: `${describeFound(equals)} where "=" should follow "${nameToken.name}"`,
      why: "A type alias names the type written after the equals sign.",
      fix: `Write "=" and a type after ${nameToken.name}, such as type ${nameToken.name} = I32;.`,
    });
  }
  cursor.index++;
  const target = valueType(cursor);
  if (!target.ok) return target;
  const semicolon = cursor.tokens[cursor.index];

  if (semicolon?.kind !== "semicolon") {
    return invalidSource(semicolon?.position ?? cursor.sourceLength, {
      message: 'Expected ";" after the type alias.',
      context: `${describeFound(semicolon)} where ";" should end the alias`,
      why: "A type alias is a declaration, and declarations end with a semicolon.",
      fix: 'Write ";" after the type, such as type Foo = I32;.',
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "typeAlias", name: nameToken.name, target: target.value, position: keyword, namePosition: nameToken.position } };
}
