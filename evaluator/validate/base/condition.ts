import { type Result } from "../../../core/result.ts";
import { invalidSource, type TuffError } from "../../../core/tuff-error.ts";
import type { Expr } from "../../ast/ast.ts";
import { type CheckExpr, type Scopes } from "./scope";
import { kindOf } from "../types/describe";

/**
 * Checks the condition of an `if` or `while`: it must be a boolean.
 * @param condition The condition expression.
 * @param keyword The keyword that owns the condition.
 * @param position Zero-based source index of the keyword.
 * @param scopes The enclosing blocks.
 * @param check Checks the condition.
 * @returns Ok if the condition is a boolean, or Err describing the failure.
 */
export function checkCondition(
  condition: Expr,
  keyword: "if" | "while",
  position: number,
  scopes: Scopes,
  check: CheckExpr,
): Result<null, TuffError> {
  const found = check(condition, scopes);
  if (!found.ok) return found;

  if (found.value !== "boolean") {
    return invalidSource(position, {
      message: `The condition of "${keyword}" must be a boolean, but it is a ${kindOf(found.value)}.`,
      context: `the "${keyword}" at position ${position}`,
      why: "A condition chooses a path only by a boolean, and a number does not convert to one.",
      fix: `Compare the number to get a boolean, such as ${keyword} (x != 0).`,
    });
  }
  return { ok: true, value: null };
}

