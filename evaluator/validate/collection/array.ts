import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { ArrayExpr, AssignIndexStatement, Expr, IndexExpr } from "../../ast/ast";
import { commonType } from "../../ast/numeric";
import { notStorable, storable } from "../assignment";
import { emptyArray, indexNotNumber, indexOutOfRange, mixedArray, noSharedType, notAnArray } from "../errors";
import { literalNumber } from "../types/integer";
import {
  isArrayType,
  kindOf,
  lookupStatic,
  type ArrayType,
  type CheckExpr,
  type Scopes,
  type Type,
  type ValueType,
} from "../scope";

/**
 * Finds the array type of a name, checking that the name is declared and holds an array.
 * @param name The name.
 * @param position Zero-based source index of the name.
 * @param scopes The enclosing blocks.
 * @returns Ok with the array type, or Err describing why the name cannot be indexed.
 */
function arrayBinding(name: string, position: number, scopes: Scopes): Result<ArrayType, TuffError> {
  const binding = lookupStatic(scopes, name);

  if (binding === undefined) {
    return invalidSource(position, {
      message: `Name "${name}" is not declared.`,
      context: `the name "${name}" at position ${position}`,
      why: "An index can select an element only of an array that a let declaration has bound.",
      fix: `Declare it with "let ${name} = [...];" before indexing it.`,
    });
  }

  if (binding.kind === "reference") {
    return invalidSource(position, {
      message: `Name "${name}" holds a reference, and only an array can be indexed.`,
      context: `the index applied to "${name}" at position ${position}`,
      why: "A reference is an alias, not an array, so its elements cannot be selected through it.",
      fix: `Index the array that "${name}" points at, by name.`,
    });
  }
  if (!isArrayType(binding.type)) return notAnArray(name, binding.type, position);
  return { ok: true, value: binding.type };
}

/**
 * Checks an index against an array's length: it must be a number, and a literal index must lie within the array.
 * @param index The index expression.
 * @param length The array's length.
 * @param position Zero-based source index of the array name.
 * @param scopes The enclosing blocks.
 * @param check Checks the index expression.
 * @returns Ok if the index is valid, or Err describing the failure.
 */
function checkIndex(index: Expr, length: number, position: number, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const found = check(index, scopes);
  if (!found.ok) return found;
  if (found.value === "boolean") return indexNotNumber(position);

  const literal = literalNumber(index);

  if (literal !== undefined && (literal.value < 0 || literal.value >= length)) {
    return indexOutOfRange(position, literal.value, length);
  }
  return { ok: true, value: null };
}

/**
 * Finds the type that two elements of an array literal give together: an Int adopts the other number's type, and two numbers
 * widen to a shared type.
 * @param current The type so far, or undefined before the first element.
 * @param found The next element's type.
 * @param position Zero-based source index of the array literal.
 * @returns Ok with the combined element type, or Err if the elements cannot share a type.
 */
function elementType(current: ValueType | undefined, found: ValueType, position: number): Result<ValueType, TuffError> {
  if (current === undefined) return { ok: true, value: found };
  if (kindOf(current) !== kindOf(found)) return mixedArray(position);
  if (current === "boolean" || found === "boolean") return { ok: true, value: "boolean" };

  const shared = commonType(current, found);
  if (shared === undefined) return noSharedType(current, found, position, "[");
  return { ok: true, value: shared };
}

/**
 * Infers the type of an array literal from its elements, which must all be booleans or all numbers.
 * @param expr The array literal.
 * @param scopes The enclosing blocks.
 * @param check Checks each element.
 * @returns Ok with the array type, or Err describing the first failure.
 */
export function inferredArray(expr: ArrayExpr, scopes: Scopes, check: CheckExpr): Result<ArrayType, TuffError> {
  let element: ValueType | undefined;

  for (const item of expr.elements) {
    const found = check(item, scopes);
    if (!found.ok) return found;
    const next = elementType(element, found.value, expr.position);
    if (!next.ok) return next;
    element = next.value;
  }
  if (element === undefined) return emptyArray(expr.position);
  return { ok: true, value: { kind: "array", element, length: expr.elements.length } };
}

/**
 * Checks the value of a declaration without an annotation: an array literal takes its inferred type, a name holding an
 * array gives that array's type, and any other expression gives its scalar type.
 * @param expr The value.
 * @param scopes The enclosing blocks.
 * @param check Checks scalar expressions.
 * @returns Ok with the value's type, or Err describing the failure.
 */
export function checkValue(expr: Expr, scopes: Scopes, check: CheckExpr): Result<Type, TuffError> {
  if (expr.kind === "array") return inferredArray(expr, scopes, check);

  if (expr.kind === "name") {
    const binding = lookupStatic(scopes, expr.name);
    if (binding?.kind === "scalar" && isArrayType(binding.type)) return { ok: true, value: binding.type };
  }
  return check(expr, scopes);
}

/**
 * Finds the type of an element read, `name[index]`: the array's element type.
 * @param expr The element read.
 * @param scopes The enclosing blocks.
 * @param check Checks the index expression.
 * @returns Ok with the element's type, or Err describing the failure.
 */
export function indexType(expr: IndexExpr, scopes: Scopes, check: CheckExpr): Result<ValueType, TuffError> {
  const array = arrayBinding(expr.name, expr.position, scopes);
  if (!array.ok) return array;
  const index = checkIndex(expr.index, array.value.length, expr.position, scopes, check);
  if (!index.ok) return index;
  return { ok: true, value: array.value.element };
}

/**
 * Checks an element assignment, `name[index] = value;`: the array must be a let mut name, and the value must be storable in
 * an element of its type.
 * @param statement The element assignment.
 * @param scopes The enclosing blocks.
 * @param check Checks the index and the assigned value.
 * @returns Ok if the assignment is valid, or Err describing the failure.
 */
export function checkAssignIndex(statement: AssignIndexStatement, scopes: Scopes, check: CheckExpr): Result<null, TuffError> {
  const array = arrayBinding(statement.name, statement.position, scopes);
  if (!array.ok) return array;

  const binding = lookupStatic(scopes, statement.name);

  if (binding === undefined || !binding.mutable) {
    return invalidSource(statement.position, {
      message: `Name "${statement.name}" is immutable, so its elements cannot be assigned.`,
      context: `the assignment to an element of "${statement.name}" at position ${statement.position}`,
      why: "Only a let mut array may change after its declaration, and that includes its elements.",
      fix: `Declare it with "let mut ${statement.name} = [...];" to allow element assignment.`,
    });
  }

  const index = checkIndex(statement.index, array.value.length, statement.position, scopes, check);
  if (!index.ok) return index;
  const value = check(statement.value, scopes);
  if (!value.ok) return value;

  if (!storable(array.value.element, value.value)) {
    return notStorable(statement.name, array.value.element, value.value, statement.position);
  }
  return { ok: true, value: null };
}
