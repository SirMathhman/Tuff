import { Ok, type Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { AstNode, BinaryNode, UnaryNode } from "../../parser/ast.ts";
import { emit, type CheckContext } from "../core/context.ts";
import { failCoded, type Checked } from "../core/shared.ts";
import { BOOL, typeName, type Type } from "../core/types.ts";

/** The dispatcher's operand callback; a logical operand is inspected without being moved. */
type CheckOperand = (context: CheckContext, node: AstNode) => Checked;

/**
 * Builds the diagnostic for a logical operator whose operand is not a Bool.
 * @param operator - The operator as written: '&&', '||', or '!'.
 * @param operand - The offending operand, which supplies the span.
 * @param type - The operand's static type.
 * @returns The diagnostic.
 */
function notBoolFault(operator: string, operand: AstNode, type: Type): Result<never, Diagnostic> {
  return failCoded(
    "type.mismatch",
    `The logical operator '${operator}' needs a Bool operand`,
    `'&&', '||', and '!' combine or negate Bool values, but this operand has type ${typeName(type)}`,
    "use a Bool operand — a comparison, an 'is' test, or 'true' / 'false'",
    operand.span,
  );
}

/**
 * Rejects a logical operand that is not a Bool.
 * @param operator - The operator as written.
 * @param operand - The operand node.
 * @param type - The operand's static type.
 * @returns The diagnostic, or undefined when the operand is a Bool.
 */
function rejectNonBool(
  operator: string,
  operand: AstNode,
  type: Type,
): Result<never, Diagnostic> | undefined {
  return type.kind === "bool" ? undefined : notBoolFault(operator, operand, type);
}

/**
 * Checks a logical binary '&&' / '||': both operands must be Bool and the
 * result is Bool. Operands are inspected without being moved, like comparison
 * operands, and a temporary a reference operand left is read through so the
 * check cannot count as an unused move.
 * @param context - The checking context.
 * @param node - The logical binary node.
 * @param checkOperand - The core checker's comparison-operand callback.
 * @returns A bool value, or a diagnostic from an operand.
 */
export function checkLogicalPair(
  context: CheckContext,
  node: BinaryNode,
  checkOperand: CheckOperand,
): Checked {
  const left = checkOperand(context, node.left);
  if (!left.ok) return left;
  const right = checkOperand(context, node.right);
  if (!right.ok) return right;
  const fault =
    rejectNonBool(node.operator, node.left, left.value.type) ??
    rejectNonBool(node.operator, node.right, right.value.type);
  if (fault !== undefined) return fault;
  for (const { temp } of [left.value, right.value]) {
    if (temp !== undefined) {
      emit(context, {
        kind: "access",
        place: { local: temp, derefs: 0 },
        write: false,
        span: node.span,
      });
    }
  }
  return Ok({ type: BOOL });
}

/**
 * Checks a logical not '!': the operand must be Bool and the result is Bool.
 * @param context - The checking context.
 * @param node - The logical not node.
 * @param checkOperand - The core checker's comparison-operand callback.
 * @returns A bool value, or a diagnostic from the operand.
 */
export function checkLogicalNot(
  context: CheckContext,
  node: UnaryNode,
  checkOperand: CheckOperand,
): Checked {
  const operand = checkOperand(context, node.operand);
  if (!operand.ok) return operand;
  const fault = rejectNonBool("!", node.operand, operand.value.type);
  if (fault !== undefined) return fault;
  const { temp } = operand.value;
  if (temp !== undefined) {
    emit(context, {
      kind: "access",
      place: { local: temp, derefs: 0 },
      write: false,
      span: node.span,
    });
  }
  return Ok({ type: BOOL });
}
