import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { EnumDeclaration, VariantExpr } from "../../ast/ast";
import { alreadyDeclared } from "../base/collection-errors";
import { duplicateVariant, unknownEnum, unknownVariant } from "../base/enum-errors";
import { lookupEnum, type Scopes, type StaticScope } from "../base/scope";
import { type EnumType } from "../types/type-model";

/**
 * Checks an enum declaration: its name must be new in the block, and no variant may be listed twice. Then the enum is bound in the block.
 * @param statement The enum declaration.
 * @param scope The block that receives the name.
 * @returns Ok after binding the enum, or Err describing the first failure.
 */
export function checkEnumDeclaration(statement: EnumDeclaration, scope: StaticScope): Result<null, TuffError> {
  if (scope.has(statement.name)) return alreadyDeclared(statement.name, statement.position);

  const seen = new Set<string>();

  for (const variant of statement.variants) {
    if (seen.has(variant)) return duplicateVariant(statement.name, variant, statement.position);
    seen.add(variant);
  }

  const type: EnumType = { kind: "enum", name: statement.name, variants: statement.variants };
  scope.set(statement.name, { kind: "enumeration", type });
  return { ok: true, value: null };
}

/**
 * Finds the enum that a variant reference names, and checks that the enum declares the variant.
 * @param expr The variant reference, Name::Variant.
 * @param scopes The enclosing blocks.
 * @returns Ok with the enum's type, or Err if the enum or the variant is not declared.
 */
export function variantType(expr: VariantExpr, scopes: Scopes): Result<EnumType, TuffError> {
  const enumType = lookupEnum(scopes, expr.enumName);
  if (enumType === undefined) return unknownEnum(expr.enumName, expr.position);
  if (!enumType.variants.includes(expr.variant)) return unknownVariant(expr.enumName, expr.variant, enumType.variants, expr.position);
  return { ok: true, value: enumType };
}
