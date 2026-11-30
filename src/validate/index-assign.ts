import type { Expression, IndexAssign } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import {
  formatType,
  isArrayType,
  typeMismatch,
  typesEqual,
  type TuffType,
  type ValidateContext,
} from "./types.ts";

/**
 * Validates an index-assignment statement: the target must resolve to an
 * array, the variable the chain reaches through must be declared `let mut`,
 * the index must be an integer, and the assigned value must match the
 * array's element type.
 *
 * @param statement - The index-assignment statement to validate.
 * @param ctx - The validation context: current-scope bindings, the root table for `global.this`, and the function/struct tables.
 * @param validateExpression - The expression rule, passed in (not imported) so this file stays a leaf and the dependency direction stays one-way.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Enforces the mutable-binding rule for array-element writes, mirroring the field-assignment rule; arrays have no per-element `mut` flag, so only the binding's mutability is checked.
 */
export function validateIndexAssign(
  statement: IndexAssign,
  ctx: ValidateContext,
  validateExpression: (
    expr: Expression,
    ctx: ValidateContext,
  ) => Result<TuffType, TuffError>,
): Result<TuffType | undefined, TuffError> {
  const { bindings, globalBindings } = ctx;
  const target = validateExpression(statement.target, ctx);
  if (!target.ok) {
    return target;
  }
  if (!isArrayType(target.value)) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `cannot write an element of ${formatType(target.value)}`,
        position: statement.position,
        hint: "only array values have elements that can be written",
      },
    };
  }
  // Writing an element mutates the array the chain reaches through, so the
  // root variable must itself be a mutable binding — arrays carry no
  // per-element `mut` flag, so the binding is the only mutability gate.
  let root: Expression = statement.target;
  while (root.kind === "field" || root.kind === "index") {
    root = root.target;
  }
  if (root.kind === "var") {
    // A 'global.this.' write reaches the top-level binding, so its mutability
    // is judged against the root table even when an inner binding shadows it.
    const bound = (root.global ? globalBindings : bindings).get(root.name);
    if (bound !== undefined && !bound.mutable) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `variable '${root.name}' is not mutable`,
          position: statement.position,
          hint: "declare it with 'let mut name = value' to allow its elements to be written",
        },
      };
    }
  }
  const index = validateExpression(statement.index, ctx);
  if (!index.ok) {
    return index;
  }
  // Mirrors the indexing-expression rule: any integer width may index.
  const indexIsInt =
    typeof index.value === "string" && index.value !== "bool";
  if (!indexIsInt) {
    return typeMismatch(index.value, "int", statement.position, "index");
  }
  const value = validateExpression(statement.value, ctx);
  if (!value.ok) {
    return value;
  }
  if (!typesEqual(value.value, target.value.element)) {
    return typeMismatch(value.value, target.value.element, statement.position);
  }
  return { ok: true, value: value.value };
}
