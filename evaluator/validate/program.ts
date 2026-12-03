import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { Body } from "../ast/ast.ts";
import { enumResult } from "./base/enum-errors.ts";
import { isEnumType } from "./base/scope.ts";
import { validateDivisors } from "./divisor.ts";
import { checkExpr } from "./expression.ts";
import { checkBody } from "./statement.ts";

/**
 * Validates a parsed program before it runs: names, mutability, references and types are checked first, in source order,
 * then the program's final value must be a number or a boolean, and last each literal division by zero is rejected.
 * @param body The parsed program.
 * @returns Ok if the program is valid, or Err describing the first failure.
 */
export function validateProgram(body: Body): Result<null, TuffError> {
  const semantic = checkBody(body, [], checkExpr);
  if (!semantic.ok) return semantic;
  if (isEnumType(semantic.value)) return enumResult(0);
  return validateDivisors(body);
}
