import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { createDepthBudget, depthEnter, depthExit, MAX_DEPTH } from "../depth.ts";
import type { AstNode } from "../parser/ast.ts";

/**
 * Evaluates an AST node and returns the numeric result or a diagnostic error.
 * @param node - The AST node to evaluate.
 * @param budget - Optional depth budget for tracking recursion.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function evaluate(node: AstNode, budget = createDepthBudget()): Result<number, Diagnostic> {
  switch (node.kind) {
    case "literal":
      return Ok(node.value);
    case "unary": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const operand = evaluate(node.operand, budget);
      depthExit(budget);
      if (!operand.ok) return operand;
      return Ok(-operand.value);
    }
    case "binary": {
      if (!depthEnter(budget)) {
        return Err({ message: `Expression nesting too deep (max ${MAX_DEPTH})` });
      }
      const left = evaluate(node.left, budget);
      if (!left.ok) {
        depthExit(budget);
        return left;
      }
      const right = evaluate(node.right, budget);
      if (!right.ok) {
        depthExit(budget);
        return right;
      }
      let result: Result<number, Diagnostic>;
      switch (node.operator) {
        case "+":
          result = Ok(left.value + right.value);
          break;
        case "-":
          result = Ok(left.value - right.value);
          break;
        case "*":
          result = Ok(left.value * right.value);
          break;
        case "/":
          result =
            right.value === 0
              ? Err({ message: "Division by zero" })
              : Ok(Math.trunc(left.value / right.value));
          break;
        case "%":
          result =
            right.value === 0
              ? Err({ message: "Modulo by zero" })
              : Ok(Math.trunc(left.value) % Math.trunc(right.value));
          break;
      }
      depthExit(budget);
      return result;
    }
  }
}
