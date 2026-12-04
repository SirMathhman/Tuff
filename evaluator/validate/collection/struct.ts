import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { StructDeclaration } from "../../ast/ast";
import { alreadyDeclared, duplicateFieldDeclaration } from "../base/collection-errors";
import { referenceField } from "../base/function-errors";
import type { Scopes, StaticScope } from "../base/scope";
import type { StructField, StructType } from "../types/type-model";
import { resolveAnnotation } from "../types/resolve";

/**
 * Checks a struct declaration and binds its name, as a type, in the block. Every field must have a distinct name and a declared type.
 * @param statement The struct declaration.
 * @param scope The block that receives the struct's name.
 * @param scopes The enclosing blocks, outermost first, which hold the types the fields may name.
 * @returns Ok after binding the struct's name, or Err describing the first failure.
 */
export function checkStructDeclaration(statement: StructDeclaration, scope: StaticScope, scopes: Scopes): Result<null, TuffError> {
  if (scope.has(statement.name)) return alreadyDeclared(statement.name, statement.position);

  const fields = new Map<string, StructField>();

  for (const declaration of statement.fields) {
    if (fields.has(declaration.name)) return duplicateFieldDeclaration(statement.name, declaration.name, declaration.position);

    if (declaration.annotation.reference !== undefined) return referenceField(statement.name, declaration.name, declaration.position);
    const type = resolveAnnotation(declaration.annotation, scopes);
    if (!type.ok) return type;
    fields.set(declaration.name, { type: type.value, mutable: declaration.mutable });
  }

  const struct: StructType = { kind: "struct", name: statement.name, fields };
  scope.set(statement.name, { kind: "definition", type: struct });
  return { ok: true, value: null };
}
