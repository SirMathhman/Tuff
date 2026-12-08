import type { ArithmeticOperator } from "../parser/ast.ts";

/**
 * Applies an arithmetic operator with the language's one definition of numeric
 * meaning: division truncates toward zero, and adding zero normalizes '-0' to
 * '0'. A float-typed division — the checker records each such site, since
 * runtime values carry no types — keeps its quotient's fraction when 'floats'
 * is set. The checker rejects every divisor it cannot prove nonzero and every
 * operation it cannot prove overflow-free before a program compiles, so this
 * function is total. The evaluator and the generated code share this function,
 * so both strategies agree exactly.
 * @param operator - The operator.
 * @param left - The left operand.
 * @param right - The right operand.
 * @param floats - Whether the operands compute in float width, keeping the
 * quotient's fraction instead of truncating it.
 * @returns The computed result.
 */
export function applyArithmetic(
  operator: ArithmeticOperator,
  left: number,
  right: number,
  floats = false,
): number {
  let result: number;
  switch (operator) {
    case "+":
      result = left + right;
      break;
    case "-":
      result = left - right;
      break;
    case "*":
      result = left * right;
      break;
    case "/":
      result = floats ? left / right : Math.trunc(left / right);
      break;
    case "%":
      result = left % right;
      break;
  }
  // Adding zero turns -0 into 0.
  return result + 0;
}
