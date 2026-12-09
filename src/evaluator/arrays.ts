import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import type {
  AstNode,
  ArrayLiteralNode,
  IndexNode,
  IsTypeNode,
  StatementNode,
} from "../parser/ast.ts";
import type { ArrayValue, Cell, Environment, Value, Evaluated } from "./environment.ts";
import { isCell, numberValue, rejectUnwindInValue, scalarValue } from "./environment.ts";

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
 * Steps an indexed base's cell down to its storage: a slice local holds the
 * borrowed array's cell itself, so a slice's storage is one cell deeper than
 * a direct array read's.
 * @param cell - The cell the base place resolved to.
 * @returns The storage the index acts on.
 */
function indexedStorage(cell: Cell): Value {
  const stored = cell.value;
  return isCell(stored) ? stored.value : stored;
}

/**
 * Builds the internal fault for indexing a storage the checker should have
 * kept an array or a string handle.
 * @param node - The index expression.
 * @returns The diagnostic.
 */
function notAnArrayFault(node: IndexNode): Diagnostic {
  return diagnostic(
    "Indexed a value that is not an array",
    "the checker should have rejected indexing a non-array",
    "report this as an internal fault",
    node.span,
  );
}

/**
 * Resolves an indexed write to its backing array and position. The checker
 * proves every index inside its storage before compilation, so no run-time
 * bounds check remains, and refuses a string base: only reads go through one.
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
  const array = indexedStorage(cell.value);
  if (!Array.isArray(array)) return Err(notAnArrayFault(node));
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
 * Evaluates the indexed read 'xs[i]' against live storage. A string handle's
 * storage is its text: the checker proved the index inside its code points,
 * so the read takes one code point as a Char's numeric value, spread-counted
 * exactly as '.length' counts. An array's read takes one element.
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
  const cell = core.evalPlace(node.target, env, folded);
  if (!cell.ok) return cell;
  const storage = indexedStorage(cell.value);
  if (!Array.isArray(storage) && typeof storage !== "string") return Err(notAnArrayFault(node));
  const index = core.evaluate(node.index, env, folded);
  if (!index.ok) return index;
  const position = numberValue(index.value);
  // The checker proved the position inside the storage, so the code point is
  // there to read; the optional chain only satisfies the index's type.
  return typeof storage === "string"
    ? Ok([...storage][position]?.codePointAt(0))
    : Ok(storage[position]);
}
