import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { AstNode } from "../parser/ast.ts";

export function evaluate(node: AstNode): Result<number, Diagnostic> {
  switch (node.kind) {
    case "literal":
      return Ok(node.value);
    case "unary": {
      const operand = evaluate(node.operand);
      if (!operand.ok) return operand;
      return Ok(-operand.value);
    }
    case "binary": {
      const left = evaluate(node.left);
      if (!left.ok) return left;
      const right = evaluate(node.right);
      if (!right.ok) return right;
      switch (node.operator) {
        case "+":
          return Ok(left.value + right.value);
        case "-":
          return Ok(left.value - right.value);
        case "*":
          return Ok(left.value * right.value);
        case "/":
          if (right.value === 0) {
            return Err({ message: "Division by zero" });
          }
          return Ok(Math.trunc(left.value / right.value));
        case "%":
          if (right.value === 0) {
            return Err({ message: "Modulo by zero" });
          }
          return Ok(Math.trunc(left.value) % Math.trunc(right.value));
      }
    }
  }
}