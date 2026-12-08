import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic, type SourceSpan } from "../diagnostic/diagnostic.ts";
import type { ArithmeticOperator } from "../parser/ast.ts";

/**
 * Applies an arithmetic operator with the language's one definition of numeric
 * meaning: division truncates toward zero, a zero divisor on '/' or '%' is a
 * runtime diagnostic, a result outside the safe-integer range is an overflow
 * diagnostic, and adding zero normalizes '-0' to '0'. The evaluator and the
 * generated code share this function, so both strategies agree exactly.
 * @param operator - The operator.
 * @param left - The left operand.
 * @param right - The right operand.
 * @param span - The source of the operation.
 * @returns The result or a runtime diagnostic.
 */
export function applyArithmetic(
  operator: ArithmeticOperator,
  left: number,
  right: number,
  span: SourceSpan,
): Result<number, Diagnostic> {
  if (right === 0 && (operator === "/" || operator === "%")) {
    return Err(
      diagnostic(
        operator === "/" ? "Division by zero" : "Modulo by zero",
        `the right side of '${left} ${operator} 0' evaluated to zero`,
        "guard the operation with 'if (divisor != 0)'",
        span,
      ),
    );
  }
  const operations = {
    "+": () => left + right,
    "-": () => left - right,
    "*": () => left * right,
    "/": () => Math.trunc(left / right),
    "%": () => left % right,
  };
  const result = operations[operator]();
  if (!Number.isSafeInteger(result)) {
    return Err(
      diagnostic(
        `Integer overflow in ${left} ${operator} ${right}`,
        `the result's magnitude exceeds ${Number.MAX_SAFE_INTEGER}`,
        "keep intermediate values within that range",
        span,
      ),
    );
  }
  // Adding zero turns -0 into 0.
  return Ok(result + 0);
}
