import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { Body } from "../ast/ast.ts";
import { checkBody } from "./statement.ts";
import { checkExpr } from "./expression.ts";
import { validateDivisors } from "./divisor.ts";

/**
 * Validates a parsed program before it runs: names, mutability, references and types are checked first, in source order,
 * and then each literal division by zero is rejected.
 * @param body The parsed program.
 * @returns Ok if the program is valid, or Err describing the first failure.
 */
export function validateProgram(body: Body): Result<null, TuffError> {
  const semantic = checkBody(body, [], checkExpr);
  if (!semantic.ok) return semantic;
  return validateDivisors(body);
}
