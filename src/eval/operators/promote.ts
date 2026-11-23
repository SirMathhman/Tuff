import { type Annotation, type IntType, INT_RANGES, PLAIN_NUMBER_DEFAULT, type StructField } from "../../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../../errors.ts";
import { integerOutOfRangeAt } from "../../error-builders.ts";
import { type Cell, type Integer, type Value, isInteger } from "../values.ts";

/**
 * A plain number in arithmetic with a sized integer takes that integer's type, and must lie in its range.
 * @param left - The left operand.
 * @param right - The right operand.
 * @param where - The token of the operator.
 * @returns The two operands, with a plain number converted, or the range error.
 */
export function promotePlainNumber(left: Value, right: Value, where: ErrorWhere): Result<[Value, Value], TuffError> {
  if (isInteger(left) && typeof right === "number") {
    const converted = promoteTo(right, left.type, where);

    return converted.ok ? ok<[Value, Value]>([left, converted.value]) : converted;
  }

  if (typeof left === "number" && isInteger(right)) {
    const converted = promoteTo(left, right.type, where);

    return converted.ok ? ok<[Value, Value]>([converted.value, right]) : converted;
  }

  return ok<[Value, Value]>([left, right]);
}

/**
 * Converts a plain number to a sized integer of one type. The number must lie in the type's range.
 * @param value - The plain number.
 * @param type - The sized type to convert to.
 * @param where - The token the conversion is for.
 * @returns The sized integer, or an IntegerOutOfRange error.
 */
export function promoteTo(value: number, type: IntType, where: ErrorWhere): Result<Integer, TuffError> {
  const range = INT_RANGES[type];
  const exact = BigInt(value);

  return exact >= range.min && exact <= range.max ? ok<Integer>({ kind: "integer", type, value: exact }) : integerOutOfRangeAt(where, exact, type, range.min, range.max);
}

/**
 * Gives a plain number the sized type of the value it replaces or is stored beside. Other values are unchanged.
 * @param value - The value being written.
 * @param current - The value already stored in the place it is written to, if any.
 * @param where - The token of the write.
 * @returns The value, converted when it is a plain number and the current value is a sized integer.
 */
export function coerceLike(value: Value, current: Value | undefined, where: ErrorWhere): Result<Value, TuffError> {
  return typeof value === "number" && current !== undefined && isInteger(current) && current.type === PLAIN_NUMBER_DEFAULT ? promoteTo(value, current.type, where) : ok(value);
}

/**
 * Gives a plain number the type a declared position requires. Only I32 is the default type of a plain number, so an I32 position converts one; other sized positions do not.
 * @param value - The value at the position.
 * @param annotation - The type the position declares, if any.
 * @param where - The token of the position.
 * @returns The value, converted where it is a plain number and the position is I32, or an IntegerOutOfRange error.
 */
export function fitAnnotation(value: Value, annotation: Annotation | undefined, where: ErrorWhere): Result<Value, TuffError> {
  if (typeof value === "number" && annotation === PLAIN_NUMBER_DEFAULT) {
    return promoteTo(value, PLAIN_NUMBER_DEFAULT, where);
  }

  if (Array.isArray(value) && typeof annotation === "object" && annotation.kind === "array" && annotation.element === "I32") {
    return value.reduce<Result<Value, TuffError>>((acc, element) => {
      if (!acc.ok) {
        return acc;
      }

      const fitted = fitAnnotation(element, "I32", where);

      return fitted.ok ? ok<Value>([...(acc.ok && Array.isArray(acc.value) ? acc.value : []), fitted.value]) : fitted;
    }, ok<Value>([]));
  }

  return ok(value);
}

/**
 * Gives plain numbers in a place the type its binding declares, or the type of the value it already holds.
 * @param value - The value being written.
 * @param cell - The storage the value is written to.
 * @param where - The token of the write.
 * @returns The value, converted as needed, or an IntegerOutOfRange error.
 */
export function fitCell(value: Value, cell: Cell, where: ErrorWhere): Result<Value, TuffError> {
  return cell.annotation === undefined ? coerceLike(value, cell.value, where) : fitAnnotation(value, cell.annotation, where);
}

/**
 * Gives plain numbers among a record's fields the type each field declares.
 * @param given - The fields of the record, by name.
 * @param fields - The declared fields of its struct.
 * @param where - The token of the constructor.
 * @returns The fields with plain numbers converted, or an IntegerOutOfRange error.
 */
export function fitRecordFields(given: Map<string, Value>, fields: StructField[], where: ErrorWhere): Result<Map<string, Value>, TuffError> {
  return [...given].reduce<Result<Map<string, Value>, TuffError>>((acc, [name, value]) => {
    if (!acc.ok) {
      return acc;
    }

    const field = fields.find((candidate) => candidate.name === name);
    const fitted = field === undefined ? ok(value) : fitAnnotation(value, field.annotation, where);

    return fitted.ok ? ok(new Map(acc.value).set(name, fitted.value)) : fitted;
  }, ok(new Map<string, Value>()));
}
