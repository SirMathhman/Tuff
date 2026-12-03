import { type Result } from "../../core/result.ts";
import { internalError, type TuffError } from "../../core/tuff-error.ts";
import type { Operand, VariantExpr, VariantValue } from "../ast/ast.ts";
import { isNum } from "../ast/atoms.ts";
import { isEnumeration, lookup, type Env } from "./runtime/env.ts";

/**
 * Gives the value that a variant reference names: its enum, its variant, and the declaration of the enum it is named in.
 * @param expr The variant reference, Name::Variant.
 * @param env The blocks being evaluated, outermost first.
 * @returns The variant as a value.
 */
export function variantOf(expr: VariantExpr, env: Env): VariantValue {
  const binding = lookup(env, expr.enumName);
  const declaration = binding !== undefined && isEnumeration(binding.value) ? binding.value.declaration : undefined;
  return { kind: "variant", enum: expr.enumName, variant: expr.variant, declaration };
}

/**
 * Gives the exit code of a program from its final value: 1 for true, 0 for false, and the number itself.
 * The validator rejects a program whose final value is an enum, so a variant here means the AST was built wrongly.
 * @param value The program's final value.
 * @returns Ok with the exit code, or Err if the value is an enum variant.
 */
export function exitCodeOf(value: Operand): Result<number, TuffError> {
  if (typeof value === "boolean") return { ok: true, value: value ? 1 : 0 };
  if (isNum(value)) return { ok: true, value: value.value };
  return internalError(0, {
    message: "The program's final value is an enum variant, which has no exit code.",
    context: "the final value of the program",
    why: "The validator requires a number or a boolean as the final value, so this value should not reach evaluation.",
    fix: "End the program with a number, a boolean, or a comparison of enum values.",
  });
}
