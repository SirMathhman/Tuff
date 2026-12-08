import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import type {
  AstNode,
  FieldAccessNode,
  IsTypeNode,
  StatementNode,
  StructLiteralNode,
} from "../parser/ast.ts";
import type { Cell, Environment, StructValue } from "./environment.ts";
import {
  fieldValue,
  isCell,
  isStructValue,
  makeStructValue,
  rejectUnwindInValue,
} from "./environment.ts";
import type { Evaluated, ExecuteOptions } from "./evaluator.ts";

/**
 * The core evaluator callbacks struct evaluation needs, injected so this module
 * and the main evaluator keep acyclic imports.
 */
export interface StructEvalCore {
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

/**
 * Resolves the struct record a field access reads through. Field writes reach
 * the same record, so mutating a field updates the variable's own storage.
 * @param core - The injected evaluator callbacks.
 * @param node - The field access expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The struct record, or a runtime diagnostic.
 */
export function evalStructRecord(
  core: StructEvalCore,
  node: FieldAccessNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Result<StructValue, Diagnostic> {
  const cell = core.evalPlace(node.target, options, env, folded);
  if (!cell.ok) return Err(cell.error);
  const value = cell.value.value;
  if (!isStructValue(value)) {
    return Err(
      diagnostic(
        "Accessed a field of a value that is not a struct",
        "the checker should have rejected a field access on a non-struct",
        "report this as an internal fault",
        node.span,
      ),
    );
  }
  return Ok(value);
}

/**
 * Evaluates a struct literal into a fresh struct record, one evaluated entry
 * per written value.
 * @param core - The injected evaluator callbacks.
 * @param node - The struct literal.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The new struct value, or a runtime diagnostic.
 */
export function evalStructLiteral(
  core: StructEvalCore,
  node: StructLiteralNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const fields = makeStructValue();
  for (const entry of node.entries) {
    // An entry is a value position: the checker rejects a break or continue there.
    const value = rejectUnwindInValue(core.evaluate(entry.value, options, env, folded), node.span);
    if (!value.ok) return value;
    // The checker guarantees every entry is a declared scalar field.
    fields[entry.name] = fieldValue(value.value);
  }
  return Ok(fields);
}

/**
 * Evaluates the field read 'pt.x': the base is evaluated once, a string base
 * yields its code-point count for 'length', and a struct base yields its
 * named field.
 * @param core - The injected evaluator callbacks.
 * @param node - The field access expression.
 * @param options - Host limits.
 * @param env - Variable bindings.
 * @param folded - The statically folded 'is' results.
 * @returns The field's scalar value, or a runtime diagnostic.
 */
export function evalFieldRead(
  core: StructEvalCore,
  node: FieldAccessNode,
  options: ExecuteOptions,
  env: Environment,
  folded: ReadonlyMap<IsTypeNode, boolean>,
): Evaluated {
  const base = core.evaluate(node.target, options, env, folded);
  if (!base.ok) return base;
  if (typeof base.value === "string") {
    if (node.field !== "length") {
      return Err(
        diagnostic(
          `String has no member '${node.field}'`,
          "the checker should have rejected a read of any string member but 'length'",
          "report this as an internal fault",
          node.span,
        ),
      );
    }
    // The checker guarantees 'length': spread counts code points, not units.
    return Ok([...base.value].length);
  }
  // An array or slice read of 'length' counts its storage, which a slice's cell holds.
  const storage = isCell(base.value) ? base.value.value : base.value;
  if (node.field === "length" && Array.isArray(storage)) return Ok(storage.length);
  if (!isStructValue(base.value)) {
    return Err(
      diagnostic(
        "Accessed a field of a value that is not a struct",
        "the checker should have rejected a field access on a non-struct",
        "report this as an internal fault",
        node.span,
      ),
    );
  }
  return Ok(base.value[node.field]);
}
