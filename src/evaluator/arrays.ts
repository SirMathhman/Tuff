import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import type {
  AstNode,
  ArrayLiteralNode,
  IndexNode,
  IsTypeNode,
  StatementNode,
} from "../parser/ast.ts";
import type { ArrayValue, Cell, Environment, Value } from "./environment.ts";
import { isCell, rejectUnwindInValue } from "./environment.ts";
import type { Evaluated, ExecuteOptions } from "./evaluator.ts";

/**
 * The core evaluator callbacks array evaluation needs, injected so this module
 * and the main evaluator keep acyclic imports.
 */
export interface ArrayEvalCore {
  /** Resolves a place expression to the cell it names. */
  evalPlace: (
    node: AstNode,
    options: ExecuteOptions,
    env: Environment,
    folded: ReadonlyMap<IsTypeNode, boolean>,
  ) => Result<Cell, Diagnostic>;
  /** Evaluates any statement node under the main evaluator. */
  evaluate: (
    node: StatementNode,
    options: ExecuteOptions,
    env: Environment,
    folded: ReadonlyMap<IsTypeNode, boolean>,
  ) => Evaluated;
}

/** An array storage position validated at run time. */
interface IndexedSlot {
  /** The array the Tuff variable holds; widened because a tuple is also an array at run time. */
  array: Value[];
  /** The element position, known to be in range. */
  position: number;
}

/**
 * Resolves an indexed write or read to its backing array and a validated
 * position. A slice names its backing array's cell, so the stored value is one
 * cell deeper than a direct array read and is stepped through when it is one.
 * A computed index that falls outside the array becomes a runtime diagnostic,
 * mirroring the overflow and division-by-zero checks.
 * @param core - The injected evaluator callbacks.
 * @param node - The index expression naming the storage.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The slot or a runtime diagnostic.
 */
export function evalIndexedSlot(
  core: ArrayEvalCore,
  node: IndexNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Result<IndexedSlot, Diagnostic> {
  const cell = core.evalPlace(node.target, options, env, folded);
  if (!cell.ok) return cell;
  const stored = cell.value.value;
  // A slice local holds the borrowed array's cell itself, so indexing a slice
  // steps through one more level of storage than indexing the array directly.
  const array = isCell(stored) ? stored.value : stored;
  if (!Array.isArray(array)) {
    return Err(
      diagnostic(
        "Indexed a value that is not an array",
        "the checker should have rejected indexing a non-array",
        "report this as an internal fault",
        node.span,
      ),
    );
  }
  const index = core.evaluate(node.index, options, env, folded);
  if (!index.ok) return index;
  const position = index.value as number;
  if (!Number.isSafeInteger(position) || position < 0 || position >= array.length) {
    return Err(
      diagnostic(
        `Array index ${position} is out of range`,
        `the array holds ${array.length} element${array.length === 1 ? "" : "s"}, so valid indices run from 0 to ${array.length - 1}`,
        "use an index within that range",
        node.span,
      ),
    );
  }
  return Ok({ array, position });
}

/**
 * Evaluates an array literal into a fresh JavaScript array, one evaluated
 * element per written value.
 * @param core - The injected evaluator callbacks.
 * @param node - The array literal.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The new array value, or a runtime diagnostic.
 */
export function evalArrayLiteral(
  core: ArrayEvalCore,
  node: ArrayLiteralNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const elements: ArrayValue = [];
  for (const element of node.elements) {
    const value = rejectUnwindInValue(core.evaluate(element, options, env, folded), node.span);
    if (!value.ok) return value;
    // The checker guarantees every element is a scalar or a string handle.
    elements.push(value.value as number | boolean | string);
  }
  return Ok(elements);
}

/**
 * Evaluates the indexed read 'xs[i]' against live storage.
 * @param core - The injected evaluator callbacks.
 * @param node - The index expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The element value, or a runtime diagnostic.
 */
export function evalIndexRead(
  core: ArrayEvalCore,
  node: IndexNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const slot = evalIndexedSlot(core, node, options, env, folded);
  return slot.ok ? Ok(slot.value.array[slot.value.position]) : slot;
}
