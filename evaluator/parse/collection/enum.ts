import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { IdentifierToken, Token } from "../../../lexer/tokens.ts";
import type { EnumDeclaration, VariantExpr, VariantValue } from "../../ast/ast.ts";
import { describeFound, type Cursor } from "../base/cursor";

/**
 * Reports whether the token at an index is a brace of the given character.
 * @param tokens The tokens.
 * @param index Index of the token to check.
 * @param brace The brace character.
 * @returns True if that token is the brace.
 */
function isBrace(tokens: Token[], index: number, brace: "{" | "}"): boolean {
  const token = tokens[index];
  return token?.kind === "brace" && token.brace === brace;
}

/**
 * Reports whether a name is followed by two colons, which starts a variant such as Color::Red.
 * @param tokens The tokens.
 * @param index Index of the name's token.
 * @returns True if the name starts a variant.
 */
export function startsVariant(tokens: Token[], index: number): boolean {
  return tokens[index + 1]?.kind === "doubleColon";
}

/**
 * Parses a variant written as Name::Variant, after the enum's name has been read.
 * @param cursor The read position, at the enum's name.
 * @param nameToken The enum's name token.
 * @returns Ok with the variant's enum and name, or Err if no variant name follows the colons.
 */
export function variantNamed(cursor: Cursor, nameToken: IdentifierToken): Result<VariantValue, TuffError> {
  cursor.index += 2;
  const token = cursor.tokens[cursor.index];

  if (token?.kind !== "identifier") {
    return invalidSource(token?.position ?? cursor.sourceLength, {
      message: `Expected a variant name after "${nameToken.name}::".`,
      context: `${describeFound(token)} where a variant of ${nameToken.name} should follow "::"`,
      why: "A variant is written as the enum's name, two colons, and the variant's name, such as Color::Red.",
      fix: `Write the name of a variant of ${nameToken.name} after "::", such as ${nameToken.name}::Red.`,
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "variant", enum: nameToken.name, variant: token.name } };
}

/**
 * Parses a variant used as a value, `Name::Variant`, after the enum's name has been read.
 * @param cursor The read position, at the enum's name.
 * @param nameToken The enum's name token.
 * @returns Ok with the variant reference, or Err if no variant name follows the colons.
 */
export function variantOperand(cursor: Cursor, nameToken: IdentifierToken): Result<VariantExpr, TuffError> {
  const named = variantNamed(cursor, nameToken);
  if (!named.ok) return named;
  return { ok: true, value: { kind: "variant", enumName: named.value.enum, variant: named.value.variant, position: nameToken.position } };
}

/**
 * Parses the variants of an enum declaration, separated by commas, with an optional comma after the last one.
 * @param cursor The read position, just past the opening brace.
 * @param name The enum's name, for messages.
 * @returns Ok with the variant names in order, or Err if a variant name is missing.
 */
function variantList(cursor: Cursor, name: string): Result<string[], TuffError> {
  const variants: string[] = [];

  for (;;) {
    const token = cursor.tokens[cursor.index];

    if (token?.kind !== "identifier") {
      return invalidSource(token?.position ?? cursor.sourceLength, {
        message: `Expected a variant name in the enum "${name}".`,
        context: `${describeFound(token)} where a variant of ${name} should be`,
        why: "An enum declaration lists its variants by name, and an enum needs at least one.",
        fix: `Write a variant name inside the braces, such as enum ${name} { First, Second }.`,
      });
    }
    variants.push(token.name);
    cursor.index++;
    if (cursor.tokens[cursor.index]?.kind !== "comma") return { ok: true, value: variants };
    cursor.index++;
    if (isBrace(cursor.tokens, cursor.index, "}")) return { ok: true, value: variants };
  }
}

/**
 * Parses an enum declaration, `enum Name { Variant, ... }`.
 * @param cursor The read position, at the enum keyword.
 * @returns Ok with the declaration, or Err describing the failure.
 */
export function enumDeclaration(cursor: Cursor): Result<EnumDeclaration, TuffError> {
  const keyword = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: 'Expected a name after "enum".',
      context: `${describeFound(nameToken)} where the enum's name should be`,
      why: "An enum declaration names the type it declares.",
      fix: "Write a name after enum, such as enum Color { Red, Blue }.",
    });
  }

  if (!isBrace(cursor.tokens, cursor.index + 1, "{")) {
    return invalidSource(cursor.tokens[cursor.index + 1]?.position ?? cursor.sourceLength, {
      message: `Expected "{" after the enum name "${nameToken.name}".`,
      context: `${describeFound(cursor.tokens[cursor.index + 1])} where "{" should follow the name`,
      why: "The variants of an enum are listed inside braces.",
      fix: `Write "{" after the name, such as enum ${nameToken.name} { Red, Blue }.`,
    });
  }
  cursor.index += 2;
  const variants = variantList(cursor, nameToken.name);
  if (!variants.ok) return variants;

  if (!isBrace(cursor.tokens, cursor.index, "}")) {
    return invalidSource(cursor.tokens[cursor.index]?.position ?? cursor.sourceLength, {
      message: `Expected "}" to close the enum "${nameToken.name}".`,
      context: `${describeFound(cursor.tokens[cursor.index])} where "}" should close the variants`,
      why: "The variants of an enum are enclosed in braces, so the closing brace is required after the last variant.",
      fix: 'Write "}" after the last variant, and separate variants with commas.',
    });
  }
  cursor.index++;
  return { ok: true, value: { kind: "enum", name: nameToken.name, variants: variants.value, position: keyword } };
}
