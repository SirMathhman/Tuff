import { type Result } from "../../core/result.ts";
import { invalidSource, type TuffError } from "../../core/tuff-error.ts";
import type { NumType } from "../ast/numeric.ts";
import { kindOf, typeName, type ValueType } from "./scope.ts";

/**
 * Reports an operand whose kind does not match what its operator requires.
 * @param found The type of the operand.
 * @param required The kind the operator requires: "number" for any number type.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns A failed Result naming the mismatch.
 */
export function typeMismatch(found: ValueType, required: "boolean" | "number", position: number, op: string): Result<never, TuffError> {
  if (required === "number") {
    return invalidSource(position, {
      message: `"${op}" needs numbers, but one of its operands is a ${kindOf(found)}.`,
      context: `the "${op}" operator at position ${position}`,
      why: "Arithmetic operators work only on numbers, and a boolean does not convert to one.",
      fix: "Use a number here, or combine booleans with && and ||.",
    });
  }
  return invalidSource(position, {
    message: `"${op}" needs booleans, but one of its operands is a ${kindOf(found)}.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Logical operators work only on booleans, and a number does not convert to one.",
    fix: "Compare the number with == or != to get a boolean, such as x != 0.",
  });
}

/**
 * Reports two number types that no type can hold together, so an operation between them has no result type.
 * @param left The left operand's type.
 * @param right The right operand's type.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns A failed Result naming the pair.
 */
export function noSharedType(left: NumType, right: NumType, position: number, op: string): Result<never, TuffError> {
  return invalidSource(position, {
    message: `"${op}" cannot combine a ${typeName(left)} and a ${typeName(right)}, because no number type holds both.`,
    context: `the "${op}" operator at position ${position}`,
    why: "The result of an operation has a type whose range holds both operands, and no type holds the ranges of these two.",
    fix: "Use operands of the same type, or of types that share a wider one, such as U8 and I8, which combine to I16.",
  });
}

/**
 * Reports a negation of a boolean, which has no negative value.
 * @param position Zero-based source index of the minus sign.
 * @returns A failed Result describing the error.
 */
export function negatedBoolean(position: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: '"-" needs a number, but its operand is a boolean.',
    context: `the "-" at position ${position}`,
    why: "Negation works only on numbers, and a boolean has no negative value.",
    fix: "Remove the minus, or negate a number.",
  });
}

/**
 * Reports a literal whose value lies outside its suffix's range.
 * @param position Zero-based source index of the literal.
 * @param value The literal's value.
 * @param type The type named by the literal's suffix.
 * @param min The smallest value the type holds.
 * @param max The largest value the type holds.
 * @returns A failed Result describing the literal.
 */
export function literalOutOfRange(position: number, value: number, type: NumType, min: number, max: number): Result<never, TuffError> {
  return invalidSource(position, {
    message: `The literal ${value}${type} is outside the range of ${type}, which holds ${min} to ${max}.`,
    context: `the literal at position ${position}`,
    why: `A ${type} literal must hold a value that its type can store, from ${min} to ${max}.`,
    fix: `Write a value from ${min} to ${max}, or use a wider type.`,
  });
}
