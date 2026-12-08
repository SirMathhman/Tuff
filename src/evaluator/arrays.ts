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
import { isCell, numberValue, rejectUnwindInValue, scalarValue } from "./environment.ts";
import type { Evaluated } from "./evaluator.ts";

/**
 * The core evaluator callbacks array evaluation needs, injected so this module
 * and the main evaluator keep acyclic imports.
 */
export interface ArrayEvalCore {
  /** Resolves a place expression to the cell it names. */
  evalPlace: (
    node: AstNode,
    env: Environment,
    folded: ReadonlyMap<IsTypeNode, boolean>,
  ) => Result<Cell, Diagnostic>;
  /** Evaluates any statement node under the main evaluator. */
  evaluate: (
    node: StatementNode,
    env: Environment,
    folded: ReadonlyMap<IsTypeNode, boolean>,
  ) => Evaluated;
}

/** An array storage position. */
interface IndexedSlot {
  /** The array the Tuff variable holds; widened because a tuple is also an array at run time. */
  array: Value[];
  /** The element position, proven inside the storage before compilation. */
  position: number;
}

/**
 * Resolves an indexed write or read to its backing array and position. A slice
 * names its backing array's cell, so the stored value is one cell deeper than a
 * direct array read and is stepped through when it is one. The checker proves
 * every index inside its storage before compilation, so no run-time bounds
 * check remains.
 * @param core - The injected evaluator callbacks.
 * @param node - The index expression naming the storage.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The slot or a runtime diagnostic.
 */
export function evalIndexedSlot(
  core: ArrayEvalCore,
  node: IndexNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Result<IndexedSlot, Diagnostic> {
  const cell = core.evalPlace(node.target, env, folded);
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
  const index = core.evaluate(node.index, env, folded);
  if (!index.ok) return index;
  return Ok({ array, position: numberValue(index.value) });
}

/**
 * Evaluates an array literal into a fresh JavaScript array, one evaluated
 * element per written value.
 * @param core - The injected evaluator callbacks.
 * @param node - The array literal.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The new array value, or a runtime diagnostic.
 */
export function evalArrayLiteral(
  core: ArrayEvalCore,
  node: ArrayLiteralNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const elements: ArrayValue = [];
  for (const element of node.elements) {
    const value = rejectUnwindInValue(core.evaluate(element, env, folded), node.span);
    if (!value.ok) return value;
    // The checker guarantees every element is a scalar or a string handle.
    elements.push(scalarValue(value.value));
  }
  return Ok(elements);
}

/**
 * Evaluates the indexed read 'xs[i]' against live storage.
 * @param core - The injected evaluator callbacks.
 * @param node - The index expression.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The element value, or a runtime diagnostic.
 */
export function evalIndexRead(
  core: ArrayEvalCore,
  node: IndexNode,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const slot = evalIndexedSlot(core, node, env, folded);
  return slot.ok ? Ok(slot.value.array[slot.value.position]) : slot;
}
