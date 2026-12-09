import type { AstNode } from "../parser/ast.ts";
import { isPlaceNode } from "../parser/ast.ts";
import { resolve, type EmissionContext } from "./core.ts";

/**
 * Emits the cell expression one Tuff name names: the local binding, the
 * builtin 'args' cell, or — for the checker-rejected unresolved case — the
 * bare name, which fails loudly as a JavaScript reference error.
 * @param name - The Tuff name to resolve.
 * @param ctx - The emission context holding the scope stack.
 * @returns The JavaScript expression evaluating to the name's cell.
 */
export function emitCellForName(name: string, ctx: EmissionContext): string {
  const resolution = resolve(ctx, name);
  if (resolution.kind === "local") return resolution.binding;
  if (resolution.kind === "builtin") return "$rt.args";
  return name;
}

/**
 * Emits the place cell one node names, mirroring the evaluator's evalPlace
 * exactly: a variable or builtin names its cell directly; a deref of a place
 * reads through one storage level; any other deref evaluates its operand to
 * the reference itself, which names the cell; every other node is wrapped in
 * a fresh cell.
 * @param node - The place expression to resolve.
 * @param ctx - The emission context holding the scope stack.
 * @returns The JavaScript expression evaluating to the place's cell.
 */
export function emitPlaceCell(node: AstNode, ctx: EmissionContext): string {
  if (node.kind === "variableRef") return emitCellForName(node.name, ctx);
  if (node.kind !== "deref") return `$rt.values.cell(${ctx.core.value(node, ctx)})`;
  const operand = node.operand;
  if (isPlaceNode(operand)) return `(${emitPlaceCell(operand, ctx)}).value`;
  return ctx.core.value(operand, ctx);
}

/**
 * Emits the value a place node stores in its cell, the one level the
 * evaluator's indexed, tuple, field, and compound writes and deref reads all
 * go through.
 * @param node - The place expression to read through.
 * @param ctx - The emission context holding the scope stack.
 * @returns The JavaScript expression evaluating to the stored value.
 */
export function emitStored(node: AstNode, ctx: EmissionContext): string {
  return `(${emitPlaceCell(node, ctx)}).value`;
}

/**
 * Emits the storage an index or length read acts on: the place's stored
 * value, stepped through one more borrowed cell when the checker recorded the
 * base as a slice — the shape whose storage is the borrowed array's cell
 * itself. The stored expression is always parenthesized, so appending the
 * step is safe.
 * @param node - The base expression the read acts on.
 * @param ctx - The emission context holding the checker's facts.
 * @returns The JavaScript expression evaluating to the array storage.
 */
export function emitStorage(node: AstNode, ctx: EmissionContext): string {
  const stored = emitStored(node, ctx);
  return ctx.facts.borrowedBases.has(node) ? `${stored}.value` : stored;
}
