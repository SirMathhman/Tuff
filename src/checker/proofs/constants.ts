import type { BlockNode, StatementNode } from "../../parser/ast.ts";
import type { CheckContext, Scope } from "../core/context.ts";
import { applyArithmetic } from "../../runtime/arithmetic.ts";

/** The arithmetic operators, whose operands share one numeric type. */
export const ARITHMETIC_OPERATORS = ["+", "-", "*", "/", "%"];

/**
 * Folds an expression into its constant value. Literals fold directly;
 * negation and arithmetic combine folded operands through the runtime's one
 * definition of numeric meaning; a variable read resolves to the constant its
 * declaration recorded (block-local bindings first, then the scope chain);
 * a block folds when every statement but its tail is a constant `let`.
 * Anything else — a call, a mutable or non-constant variable, a fold outside
 * the safe-integer range (overflow, a zero divisor) — yields undefined.
 * @param context - The checking context, for scope lookup.
 * @param node - The expression to fold.
 * @param locals - Constant bindings introduced inside the block being folded.
 * @returns The constant value, or undefined when it is not constant.
 */
export function constantValue(
  context: CheckContext,
  node: StatementNode,
  locals?: Map<string, number>,
): number | undefined {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "unary": {
      // Logical not negates a bool, never a numeric constant.
      if (node.operator === "!") return undefined;
      const inner = constantValue(context, node.operand, locals);
      return inner === undefined ? undefined : -inner;
    }
    case "binary": {
      const { operator } = node;
      if (
        operator !== "+" &&
        operator !== "-" &&
        operator !== "*" &&
        operator !== "/" &&
        operator !== "%"
      )
        return undefined;
      const left = constantValue(context, node.left, locals);
      const right = constantValue(context, node.right, locals);
      if (left === undefined || right === undefined) return undefined;
      const folded = applyArithmetic(operator, left, right);
      return Number.isSafeInteger(folded) ? folded : undefined;
    }
    case "variableRef": {
      const local = locals?.get(node.name);
      if (local !== undefined) return local;
      let scope: Scope | undefined = context.scope;
      while (scope) {
        const found = scope.names.get(node.name);
        if (found !== undefined) return found.constant;
        scope = scope.parent;
      }
      return undefined;
    }
    case "block":
      // Copy on enter: inner bindings shadow outer ones inside the block but
      // cannot leak out, while outer block-local constants stay visible.
      return foldBlock(context, node, new Map(locals));
    default:
      return undefined;
  }
}

/**
 * Folds a block: every statement but the tail must be a `let` whose
 * initializer folds, contributing a block-local binding; the tail folds
 * against those bindings and the surrounding scope.
 * @param context - The checking context.
 * @param node - The block to fold.
 * @param locals - The block-local bindings collected so far.
 * @returns The tail's constant value, or undefined when the block is not constant.
 */
function foldBlock(
  context: CheckContext,
  node: BlockNode,
  locals: Map<string, number>,
): number | undefined {
  if (!node.hasTail) return undefined;
  const last = node.body.length - 1;
  for (const [index, statement] of node.body.entries()) {
    if (index === last) return constantValue(context, statement, locals);
    if (statement.kind !== "variableDecl") return undefined;
    const init = constantValue(context, statement.init, locals);
    if (init === undefined) return undefined;
    locals.set(statement.name, init);
  }
  return undefined;
}
