import type { Expression, IndexAssign } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import {
  formatType,
  isArrayType,
  typeMismatch,
  typesEqual,
  type BindingTable,
  type FunctionTable,
  type StructTable,
  type TuffType,
} from "./types.ts";

/**
 * Validates an index-assignment statement: the target must resolve to an
 * array, the variable the chain reaches through must be declared `let mut`,
 * the index must be an integer, and the assigned value must match the
 * array's element type.
 *
 * @param statement - The index-assignment statement to validate.
 * @param bindings - The bindings visible at this point.
 * @param globalBindings - The top-level binding table, the target of `global.this` reads and writes.
 * @param functions - The signatures of functions in scope, forwarded to the sub-expression checks.
 * @param structs - The definitions of structs in scope, forwarded to the sub-expression checks.
 * @param validateExpression - The expression rule, passed in (not imported) so this file stays a leaf and the dependency direction stays one-way.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Enforces the mutable-binding rule for array-element writes, mirroring the field-assignment rule; arrays have no per-element `mut` flag, so only the binding's mutability is checked.
 */
export function validateIndexAssign(
  statement: IndexAssign,
  bindings: BindingTable,
  globalBindings: BindingTable,
  functions: FunctionTable,
  structs: StructTable,
  validateExpression: (
    expr: Expression,
    bindings: BindingTable,
    globalBindings: BindingTable,
    functions: FunctionTable,
    structs: StructTable,
  ) => Result<TuffType, TuffError>,
): Result<TuffType | undefined, TuffError> {
  const target = validateExpression(
    statement.target,
    bindings,
    globalBindings,
    functions,
    structs,
  );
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
  const index = validateExpression(
    statement.index,
    bindings,
    globalBindings,
    functions,
    structs,
  );
  if (!index.ok) {
    return index;
  }
  // Mirrors the indexing-expression rule: any integer width may index.
  const indexIsInt =
    typeof index.value === "string" && index.value !== "bool";
  if (!indexIsInt) {
    return typeMismatch(index.value, "int", statement.position, "index");
  }
  const value = validateExpression(
    statement.value,
    bindings,
    globalBindings,
    functions,
    structs,
  );
  if (!value.ok) {
    return value;
  }
  if (!typesEqual(value.value, target.value.element)) {
    return typeMismatch(value.value, target.value.element, statement.position);
  }
  return { ok: true, value: value.value };
}
