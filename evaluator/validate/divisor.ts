import { type Result } from "../../core/result.ts";
import { divisionByZero, type TuffError } from "../../core/tuff-error.ts";
import type { Body } from "../ast/ast.ts";
import { expressionsOf } from "../ast/walk.ts";

/**
 * Validates a parsed program before it runs. A division by a literal zero is rejected even when its code is never run,
 * because the check does not depend on evaluation. Other errors, such as a divisor that is zero only at run time, stay lazy.
 * @param body The parsed program.
 * @returns Ok if the program is valid, or Err describing the first literal division by zero.
 */
export function validateDivisors(body: Body): Result<null, TuffError> {
  for (const expr of expressionsOf(body)) {
    if (expr.kind !== "chain") continue;

    for (const link of expr.links) {
      if (link.op === "/" && link.operand.kind === "literal" && typeof link.operand.value !== "boolean" && link.operand.value.value === 0) {
        return divisionByZero(link.position);
      }
    }
  }
  return { ok: true, value: null };
}
