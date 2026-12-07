import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import type {
  AstNode,
  IsTypeNode,
  StatementNode,
  TupleAccessNode,
  TupleLiteralNode,
} from "../parser/ast.ts";
import type { Cell, Environment, TupleValue } from "./environment.ts";
import { copyValue, rejectUnwindInValue } from "./environment.ts";
import type { Evaluated, ExecuteOptions } from "./evaluator.ts";

/**
 * The core evaluator callbacks tuple evaluation needs, injected so this module
 * and the main evaluator keep acyclic imports.
 */
export interface TupleEvalCore {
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

/** A tuple storage position validated before use. */
interface TupleSlot {
  /** The tuple the Tuff variable holds. */
  tuple: TupleValue;
  /** The element position, known to be in range. */
  position: number;
}

/**
 * Resolves an element access to its backing tuple and a validated position.
 * The parser writes every index directly and the checker bounds-checks it
 * statically, so a failure here means the two stages disagree.
 * @param core - The injected evaluator callbacks.
 * @param node - The element access naming the storage.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The slot or an internal-fault diagnostic.
 */
export function evalTupleSlot(
  core: TupleEvalCore,
  node: TupleAccessNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Result<TupleSlot, Diagnostic> {
  const cell = core.evalPlace(node.target, options, env, folded);
  if (!cell.ok) return cell;
  const tuple = cell.value.value;
  if (!Array.isArray(tuple)) {
    return Err(
      diagnostic(
        "Read an element of a value that is not a tuple",
        "the checker should have rejected element access on a non-tuple",
        "report this as an internal fault",
        node.span,
      ),
    );
  }
  const position = node.index;
  if (!Number.isSafeInteger(position) || position < 0 || position >= tuple.length) {
    return Err(
      diagnostic(
        `Tuple index ${position} is out of range`,
        "the checker bounds-checks every written index, so reaching this point means the two stages disagree",
        "report this as an internal fault",
        node.span,
      ),
    );
  }
  return Ok({ tuple, position });
}

/**
 * Evaluates a tuple literal into a fresh JavaScript array, one evaluated
 * element per written value.
 * @param core - The injected evaluator callbacks.
 * @param node - The tuple literal.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The new tuple value, or a runtime diagnostic.
 */
export function evalTupleLiteral(
  core: TupleEvalCore,
  node: TupleLiteralNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const elements: TupleValue = [];
  for (const element of node.elements) {
    const value = rejectUnwindInValue(core.evaluate(element, options, env, folded), node.span);
    if (!value.ok) return value;
    // The checker guarantees every element is a value, never a reference cell.
    elements.push(value.value);
  }
  return Ok(elements);
}

/**
 * Evaluates the element read 't.0' against live storage. A composite element
 * copies on read, so a tuple nested in a tuple still has value semantics.
 * @param core - The injected evaluator callbacks.
 * @param node - The element access.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The element value, or a runtime diagnostic.
 */
export function evalTupleRead(
  core: TupleEvalCore,
  node: TupleAccessNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const slot = evalTupleSlot(core, node, options, env, folded);
  if (!slot.ok) return slot;
  return Ok(copyValue(slot.value.tuple[slot.value.position]));
}
