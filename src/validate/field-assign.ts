import type { Expression, FieldAssign } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Result } from "../result.ts";
import {
  formatType,
  isStructType,
  structError,
  typeMismatch,
  typesEqual,
  type TuffType,
  type ValidateContext,
} from "./types.ts";

/**
 * Validates a field-assignment statement: the base variable must be declared
 * `let mut`, the target chain must resolve to a struct field declared `mut`,
 * and the assigned value must match that field's type.
 *
 * @param statement - The field-assignment statement to validate.
 * @param ctx - The validation context: current-scope bindings, the root table for `global.this`, and the function/struct tables.
 * @param validateExpression - The expression rule, passed in (not imported) so this file stays a leaf and the dependency direction stays one-way.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Enforces the defined-and-mutable-binding-and-mutable-field rule for struct writes, mirroring the variable assignment rule.
 */
export function validateFieldAssign(
  statement: FieldAssign,
  ctx: ValidateContext,
  validateExpression: (
    expr: Expression,
    ctx: ValidateContext,
  ) => Result<TuffType, TuffError>,
): Result<TuffType | undefined, TuffError> {
  const { bindings, globalBindings, structs } = ctx;
  const target = validateExpression(statement.target, ctx);
  if (!target.ok) {
    return target;
  }
  if (!isStructType(target.value)) {
    return structError(
      `cannot write a field of ${formatType(target.value)}`,
      statement.position,
      "only struct values have fields",
    );
  }
  // Writing a field mutates the record the chain reaches through, so the
  // root variable must itself be a mutable binding — `mut` is required on
  // both the `let` declaration and the struct field.
  let root: Expression = statement.target;
  while (root.kind === "field") {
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
          hint: "declare it with 'let mut name = value' to allow its fields to be written",
        },
      };
    }
  }
  const definition = structs.get(target.value.name);
  const fieldType = definition?.fields.get(statement.field);
  if (definition === undefined || fieldType === undefined) {
    return structError(
      `struct '${target.value.name}' has no field '${statement.field}'`,
      statement.position,
      `name one of ${target.value.name}'s fields: ${definition ? [...definition.fields.keys()].join(", ") : ""}`,
    );
  }
  if (!definition.mutableFields.has(statement.field)) {
    return structError(
      `field '${statement.field}' is not mutable`,
      statement.position,
      `declare it with 'mut ${statement.field} : Type' in the struct definition to allow writes`,
    );
  }
  const value = validateExpression(statement.value, ctx);
  if (!value.ok) {
    return value;
  }
  if (!typesEqual(value.value, fieldType)) {
    return typeMismatch(value.value, fieldType, statement.position);
  }
  return { ok: true, value: value.value };
}
