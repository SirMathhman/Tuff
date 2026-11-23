import { fitRecordFields } from "./operators/promote.ts";
import {
  ok,
  type ErrorWhere,
  type Result,
  type TuffError,
} from "../errors.ts";
import {
  type Expr,
  type RecordField,
} from "../ast.ts";
import {
  type Cell,
  type RecordValue,
  type Scope,
  type Value,
  cellsOf,
  copyValue,
  isRecord,
  isVoid,
  escapes,
  typeName,
  sameType,
  valuesOf,
} from "./values.ts";
import { findCell, matchesAnnotation, annotationName, structTableOf } from "./bindings.ts";
import { missingFieldAt, undefinedStructAt, fieldNotFoundAt, referenceEscapesAt, typeMismatchAt, useAfterMoveAt } from "../error-builders.ts";
import { type EvalRule } from "./bindings.ts";
import { resolveSlot } from "./assignments.ts";

// The position of an element: a number inside an array of the given length.
// A let annotation matches a value of exactly its type: a sized integer of that type, or a boolean for Bool.
// An array annotation matches an array of exactly its length whose elements all match its element type.
// The struct and function declarations are kept on the outermost scope of the program.
// Binds each argument to its parameter, in a new scope chain above root. Each argument is evaluated in the caller's scope and must have its parameter's type.
// A call runs the body in a scope that sees only its parameters, the program's structs, and the functions declared before it.
// A call names a let binding that holds a function value, or else a declared function.
// &name for a declared function that no binding shadows: a function value, which cannot be borrowed writably.
// Runs a function value's body on the arguments. The body sees only its parameters, the structs, and the functions the value was declared after.
// A constructor builds a record of a declared struct: every field once, each with its declared type.
/**
 * Builds a record of a declared struct: every field once, each with its declared type.
 * @param name - The value to use.
 * @param fields - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateConstruct(
  name: string,
  fields: RecordField[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const decl = structTableOf(scope).get(name);

  if (decl === undefined) {
    return undefinedStructAt(where, name);
  }

  const record = evaluateRecord(fields, where, scope, evaluateRule);

  if (!record.ok) {
    return record;
  }

  const given = valuesOf(record.value.fields);
  const missing = decl.fields
    .filter((field) => !given.has(field.name))
    .map((field) => field.name);

  if (missing.length > 0) {
    return missingFieldAt(where, name, missing);
  }

  const extra = [...given.keys()].find(
    (field) => !decl.fields.some((declared) => declared.name === field),
  );

  if (extra !== undefined) {
    return fieldNotFoundAt(
      where,
      extra,
      decl.fields.map((field) => field.name),
    );
  }

  const converted = fitRecordFields(given, decl.fields, where);

  if (!converted.ok) {
    return converted;
  }

  const wrong = decl.fields.flatMap((field) => {
    const value = converted.value.get(field.name);

    return value !== undefined && !matchesAnnotation(value, field.annotation)
      ? [{ annotation: field.annotation, value }]
      : [];
  })[0];

  if (wrong !== undefined) {
    return typeMismatchAt(
      where,
      annotationName(wrong.annotation),
      typeName(wrong.value),
    );
  }

  return ok({ kind: "record", fields: cellsOf(converted.value), struct: name });
}

// Each element must have the type of the first element, so an array has one element type.
/**
 * Evaluates an array literal, whose elements must all share one type.
 * @param elements - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateArray(
  elements: Expr[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value[], TuffError> {
  return elements.reduce<Result<Value[], TuffError>>((acc, element) => {
    if (!acc.ok) {
      return acc;
    }

    const value = evaluateRule(element, scope);

    if (!value.ok) {
      return value;
    }

    if (escapes(value.value, scope)) {
      return referenceEscapesAt(where);
    }

    if (isVoid(value.value)) {
      return typeMismatchAt(where, "a value other than Void", "a Void");
    }

    const first = acc.value[0];

    if (first !== undefined && !sameType(first, value.value)) {
      return typeMismatchAt(where, typeName(first), typeName(value.value));
    }

    return ok([...acc.value, value.value]);
  }, ok([]));
}

// Runs check on the value of an indexed or field-read expression, or returns the error that reading it gave.
/**
 * Runs a check on the value of an indexed or field-read target, or returns the error reading it gave.
 * @param target - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @param check - The value to use.
 * @returns The value, or the first error.
 */
export function withContainer<T>(
  target: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
  check: (container: Value) => Result<T, TuffError>,
): Result<T, TuffError> {
  const container = readContainer(target, scope, evaluateRule);

  return container.ok ? check(container.value) : container;
}

// The value of an indexed or field-read expression. A name is read without moving it.
/**
 * Reads the value of an indexed or field-read target without moving it.
 * @param target - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function readContainer(
  target: Expr,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return target.kind === "reference"
    ? readWithoutMoving(target.name, target.where, scope)
    : evaluateRule(target, scope);
}

// Indexing does not move the array. A nested array is copied on read, so the copy can be changed independently.
/**
 * Evaluates an index read, array[i].
 * @param target - The value to use.
 * @param index - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateIndex(
  target: Expr,
  index: Expr,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  const container = readContainer(target, scope, evaluateRule);

  if (!container.ok) {
    return container;
  }

  if (!Array.isArray(container.value)) {
    return typeMismatchAt(where, "an array", typeName(container.value));
  }

  const slot = resolveSlot(
    index,
    container.value.length,
    where,
    scope,
    evaluateRule,
  );

  if (!slot.ok) {
    return slot;
  }

  const element = container.value[slot.value];

  return ok(Array.isArray(element) ? [...element] : (element ?? 0));
}

// A record literal evaluates its fields in order. A field may not hold a reference that would outlive its target.
/**
 * Evaluates the fields of a record literal in order.
 * @param fields - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateRecord(
  fields: RecordField[],
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<RecordValue, TuffError> {
  return fields.reduce<Result<RecordValue, TuffError>>(
    (acc, field) => {
      if (!acc.ok) {
        return acc;
      }

      const value = evaluateRule(field.value, scope);

      if (!value.ok) {
        return value;
      }

      if (isVoid(value.value)) {
        return typeMismatchAt(where, "a value other than Void", "a Void");
      }

      if (escapes(value.value, scope)) {
        return referenceEscapesAt(where);
      }

      return ok({
        kind: "record",
        fields: new Map<string, Cell>([
          ...acc.value.fields,
          [field.name, { value: value.value, moved: false }],
        ]),
      });
    },
    ok({ kind: "record", fields: new Map<string, Cell>() }),
  );
}

// Reading a field copies any array in it, so the copy can change without touching the record.
/**
 * Evaluates a field read, pt.x.
 * @param target - The value to use.
 * @param name - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @param evaluateRule - The value to use.
 * @returns The value, or the first error.
 */
export function evaluateField(
  target: Expr,
  name: string,
  where: ErrorWhere,
  scope: Scope | undefined,
  evaluateRule: EvalRule,
): Result<Value, TuffError> {
  return withContainer(target, scope, evaluateRule, (container) => {
    if (!isRecord(container)) {
      return typeMismatchAt(where, "a record", typeName(container));
    }

    const field = container.fields.get(name);

    if (field === undefined) {
      return fieldNotFoundAt(where, name, [...container.fields.keys()]);
    }

    // A field shares its binding's cell, so a field of a moved binding is moved too.
    return field.moved ? useAfterMoveAt({ index: where.index, text: name }) : ok(copyValue(field.value));
  });
}

// pt.x = value; replaces the record in its mut binding with a copy that has the new field value.

/**
 * Reads a binding's value without moving it, for a borrow or a field read.
 * @param name - The value to use.
 * @param where - The value to use.
 * @param scope - The value to use.
 * @returns The value, or the first error.
 */
export function readWithoutMoving(
  name: string,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Value, TuffError> {
  const cell = findCell(name, where, scope);

  return cell.ok ? ok(cell.value.value) : cell;
}
