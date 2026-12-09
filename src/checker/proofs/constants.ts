import type { Result } from "../../result.ts";
import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { AstNode, BlockNode, StatementNode } from "../../parser/ast.ts";
import { lookup, type CheckContext, type Scope } from "../core/context.ts";
import { failCoded } from "../core/shared.ts";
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

/**
 * Folds an expression into its constant string. A string literal folds
 * directly; a variable read resolves to the constant string its declaration
 * recorded, block-local bindings first and then the scope chain, exactly as
 * the numeric fold resolves one; a block folds when every statement but its
 * tail is a constant `let`. Anything else — a call, a mutable or non-constant
 * variable, a number — yields undefined.
 * @param context - The checking context, for scope lookup.
 * @param node - The expression to fold.
 * @param locals - Constant bindings introduced inside the block being folded.
 * @returns The constant string, or undefined when it is not constant.
 */
export function constantStringValue(
  context: CheckContext,
  node: StatementNode,
  locals?: Map<string, string>,
): string | undefined {
  switch (node.kind) {
    case "stringLiteral":
      return node.value;
    case "variableRef": {
      const local = locals?.get(node.name);
      if (local !== undefined) return local;
      let scope: Scope | undefined = context.scope;
      while (scope) {
        const found = scope.names.get(node.name);
        if (found !== undefined) return found.constantString;
        scope = scope.parent;
      }
      return undefined;
    }
    case "block":
      // Copy on enter, mirroring the numeric fold: inner bindings shadow
      // outer ones inside the block but cannot leak out.
      return foldBlockString(context, node, new Map(locals));
    default:
      return undefined;
  }
}

/**
 * Folds a block's string constant: every statement but the tail must be a
 * `let` whose initializer folds, contributing a block-local binding; the tail
 * folds against those bindings and the surrounding scope.
 * @param context - The checking context, for scope lookup.
 * @param node - The block to fold.
 * @param locals - The block-local bindings collected so far.
 * @returns The tail's constant string, or undefined when the block is not constant.
 */
function foldBlockString(
  context: CheckContext,
  node: BlockNode,
  locals: Map<string, string>,
): string | undefined {
  if (!node.hasTail) return undefined;
  const last = node.body.length - 1;
  for (const [index, statement] of node.body.entries()) {
    if (index === last) return constantStringValue(context, statement, locals);
    if (statement.kind !== "variableDecl") return undefined;
    const init = constantStringValue(context, statement.init, locals);
    if (init === undefined) return undefined;
    locals.set(statement.name, init);
  }
  return undefined;
}

/**
 * Proves the code-point count of the string an indexing base names: the
 * binding's written '*Str[N]' pin when it carries one, else the constant
 * string its initializer or written expression folds to. A base whose length
 * nothing proves — a parameter, a mutable binding without a pin, a call —
 * yields undefined.
 * @param context - The checking context, for the pin and scope lookups.
 * @param base - The expression the index reads through.
 * @returns The code-point count, or undefined when nothing proves it.
 */
export function provableStringLength(context: CheckContext, base: AstNode): number | undefined {
  if (base.kind === "variableRef") {
    const found = lookup(context, base.name, base.span);
    if (found.ok && found.value.strLength !== undefined) return found.value.strLength;
  }
  const folded = constantStringValue(context, base);
  return folded === undefined ? undefined : [...folded].length;
}

/**
 * Rejects a value entering a '*Str[N]' binding whose length is not proven.
 * Only a string literal, or a read of an immutable binding whose constant
 * folds to one, proves a length; a call, a parameter, or a mutable binding
 * proves nothing and is rejected, as every unproven refinement is.
 * @param context - The checking context, for scope lookup.
 * @param value - The expression entering the binding.
 * @param expected - The code-point count the annotation demands.
 * @param role - What the value is used as, for diagnostics.
 * @returns The diagnostic, or undefined when the value proves the length.
 */
export function rejectUnprovenStringLength(
  context: CheckContext,
  value: StatementNode,
  expected: number,
  role: string,
): Result<never, Diagnostic> | undefined {
  const folded = constantStringValue(context, value);
  if (folded !== undefined && [...folded].length === expected) return undefined;
  return failCoded(
    "type.refinement",
    `${role} is not proven to be a string of length ${expected}`,
    "only a string literal, or an immutable binding whose constant folds to one, proves a length; a call, a parameter, or a mutable binding proves nothing",
    `write a string literal of ${expected} code points, or bind one to an immutable 'let' first`,
    value.span,
  );
}
