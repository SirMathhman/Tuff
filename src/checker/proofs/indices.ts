import type { Diagnostic } from "../../diagnostic/diagnostic.ts";
import type { IndexNode } from "../../parser/ast.ts";
import type { Result } from "../../result.ts";
import type { CheckContext, Range } from "../core/context.ts";
import { failCoded } from "../core/shared.ts";
import type { Type } from "../core/types.ts";
import { known } from "./ranges.ts";
import { holds, lengthOwner, operand } from "./proofs.ts";

/**
 * Rejects an index that is not proven inside its array or slice. An array's
 * length is part of its type, so the index's range must stay under it, or a
 * guard against 'xs.length' must narrow it. A slice carries no length at
 * compile time, so only a guard 'i < s.length' around the index proves it.
 * @param context - The checking context.
 * @param node - The index expression.
 * @param carried - The range the index's checked value carries.
 * @param indexed - The array or slice being indexed.
 * @returns The diagnostic, or undefined when the index is proven.
 */
export function rejectUnprovenIndex(
  context: CheckContext,
  node: IndexNode,
  carried: Range | undefined,
  indexed: Type,
): Result<never, Diagnostic> | undefined {
  if (indexed.kind === "array") {
    const range = known(context, node.index, carried);
    if (range && range.lo >= 0 && range.hi < indexed.length) return undefined;
    return unprovenIndex(
      node,
      `the index is not proven below ${indexed.length}, the array's length`,
      `guard it with 'if (i < ${targetName(node)}.length)' around the index, where 'i' is a variable or constant`,
    );
  }
  if (indexed.kind !== "slice") return undefined;
  const slice = lengthOwner(context, node.target);
  const index = operand(context, node.index);
  if (slice && index !== undefined && holds(context, { op: "below", left: index, right: slice })) {
    return undefined;
  }
  return unprovenIndex(
    node,
    "a slice carries no length at compile time, so the index must be guarded by a comparison with the slice's length",
    `guard it with 'if (i < ${targetName(node)}.length)' around the index, where 'i' is a variable or constant and the slice is a variable`,
  );
}

/**
 * Names the indexed base for a fix, when the base is a variable.
 * @param node - The index expression.
 * @returns The base's name, or a placeholder.
 */
function targetName(node: IndexNode): string {
  return node.target.kind === "variableRef" ? node.target.name : "xs";
}

/**
 * Builds the diagnostic for an index no proof covers.
 * @param node - The index expression.
 * @param why - Why the index is not proven.
 * @param fix - How to prove it.
 * @returns A failed result.
 */
function unprovenIndex(node: IndexNode, why: string, fix: string): Result<never, Diagnostic> {
  return failCoded(
    "type.indexOutOfBounds",
    "Index is not proven inside the array or slice",
    why,
    fix,
    node.index.span,
  );
}
