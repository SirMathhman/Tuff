import { type Result } from "../../../core/result";
import { divisionByZero, internalError, invalidSource, outOfRange, overflow, type TuffError } from "../../../core/tuff-error";
import { declaredOf, type TypeAnnotation } from "../../ast/annotation";
import type { CompareOp, Link, Operand } from "../../ast/ast";
import { isNum, isVariantValue } from "../../ast/atoms";
import { commonType, fits, rangeOf, type Num, type NumType } from "../../ast/numeric";

/**
 * Narrows a scalar to a number for an arithmetic or ordering operator.
 * The validator checks operand types, so a boolean or an enum variant here means the AST was built wrongly.
 * @param value The operand's value.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns Ok with the number, or Err if the value is not a number.
 */
function numberOf(value: Operand, position: number, op: string): Result<Num, TuffError> {
  if (isNum(value)) return { ok: true, value };
  return invalidSource(position, {
    message: `"${op}" needs numbers, but one of its operands is a boolean.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Arithmetic and ordering operators work only on numbers.",
    fix: "Use a number here, or combine booleans with && and ||.",
  });
}

/**
 * Narrows a scalar to a boolean for a logical operator or a conditional.
 * The validator checks operand types, so a number here means the AST was built wrongly.
 * @param value The operand's value.
 * @param position Zero-based source index of the operator.
 * @param op The operator, for the error message.
 * @returns Ok with the boolean, or Err if the value is a number.
 */
export function booleanOf(value: Operand, position: number, op: string): Result<boolean, TuffError> {
  if (typeof value === "boolean") return { ok: true, value };
  return invalidSource(position, {
    message: `"${op}" needs booleans, but one of its operands is a number.`,
    context: `the "${op}" operator at position ${position}`,
    why: "Logical operators and conditions work only on booleans.",
    fix: "Compare the number with == or != to get a boolean, such as x != 0.",
  });
}

/**
 * Converts a number to another type, which must hold its value.
 * @param num The number.
 * @param type The type to convert to.
 * @param position Zero-based source index of the operation that needs the conversion.
 * @returns Ok with the value carrying the new type, or Err if the value is outside the new type's range.
 */
export function convertTo(num: Num, type: NumType, position: number): Result<Num, TuffError> {
  if (num.type === type) return { ok: true, value: num };

  if (!fits(type, num.value)) {
    const range = rangeOf(type);
    return outOfRange(position, `${num.value}`, type, range.min, range.max);
  }
  return { ok: true, value: { value: num.value, type } };
}

/**
 * Finds the type that two numbers combine to, reporting an internal error if the validator let an impossible pair through.
 * @param a The first number.
 * @param b The second number.
 * @param position Zero-based source index of the operator.
 * @returns Ok with the common type, or Err if no type holds both.
 */
function sharedType(a: Num, b: Num, position: number): Result<NumType, TuffError> {
  const type = commonType(a.type, b.type);
  if (type !== undefined) return { ok: true, value: type };
  return internalError(position, {
    message: `No number type holds both ${a.type} and ${b.type}.`,
    context: `the operation at position ${position}`,
    why: "The validator rejects operands whose types have no common type, so this pair should not reach evaluation.",
    fix: "Make the validator reject this pair of types before evaluation.",
  });
}

/**
 * Applies `+`, `-`, `*` or `/` to two numbers, converting both to their common type.
 * @param left The left operand.
 * @param right The right operand.
 * @param link The operator and its position.
 * @returns Ok with the result, or Err if the divisor is zero or the result is out of range.
 */
function arithmetic(left: Operand, right: Operand, link: Link): Result<Operand, TuffError> {
  const l = numberOf(left, link.position, link.op);
  if (!l.ok) return l;
  const r = numberOf(right, link.position, link.op);
  if (!r.ok) return r;
  const type = sharedType(l.value, r.value, link.position);
  if (!type.ok) return type;
  const a = convertTo(l.value, type.value, link.position);
  if (!a.ok) return a;
  const b = convertTo(r.value, type.value, link.position);
  if (!b.ok) return b;

  if (link.op === "/" && b.value.value === 0) return divisionByZero(link.position);
  const x = a.value.value;
  const y = b.value.value;
  const next =
    link.op === "*" ? x * y
    : link.op === "/" ? Math.trunc(x / y)
    : link.op === "+" ? x + y
    : x - y;

  if (!Number.isSafeInteger(next)) return overflow(link.position, `${x} ${link.op} ${y}`);
  const range = rangeOf(type.value);

  if (!fits(type.value, next)) {
    return outOfRange(link.position, `${x} ${link.op} ${y}`, type.value, range.min, range.max);
  }
  return { ok: true, value: { value: next, type: type.value } };
}

/**
 * Applies one chain link to the value so far and the operand that follows it.
 * @param left The value so far.
 * @param right The value of the link's operand.
 * @param link The operator and its position.
 * @returns Ok with the combined value, or Err describing the failure.
 */
export function applyLink(left: Operand, right: Operand, link: Link): Result<Operand, TuffError> {
  if (link.op === "&&" || link.op === "||") {
    const a = booleanOf(left, link.position, link.op);
    if (!a.ok) return a;
    const b = booleanOf(right, link.position, link.op);
    if (!b.ok) return b;
    return { ok: true, value: link.op === "&&" ? a.value && b.value : a.value || b.value };
  }
  return arithmetic(left, right, link);
}

/**
 * Negates a number, keeping its type. The result must lie within that type's range.
 * @param operand The number to negate.
 * @param position Zero-based source index of the minus sign.
 * @returns Ok with the negated number, or Err if it is outside the type's range or is a boolean.
 */
export function negateValue(operand: Operand, position: number): Result<Operand, TuffError> {
  const num = numberOf(operand, position, "-");
  if (!num.ok) return num;
  const value = 0 - num.value.value;

  if (!fits(num.value.type, value)) {
    const range = rangeOf(num.value.type);
    return outOfRange(position, `-${num.value.value}`, num.value.type, range.min, range.max);
  }
  return { ok: true, value: { value, type: num.value.type } };
}

/**
 * Applies a comparison operator to two scalars. Numbers of different types compare at their common type.
 * @param left The left operand.
 * @param right The right operand.
 * @param op The comparison operator.
 * @param position Zero-based source index of the operator.
 * @returns Ok with the boolean result, or Err if the operands cannot be compared.
 */
export function compareScalars(left: Operand, right: Operand, op: CompareOp, position: number): Result<Operand, TuffError> {
  if (isVariantValue(left) || isVariantValue(right)) return { ok: true, value: sameScalar(left, right) === (op !== "!=") };

  if (typeof left === "boolean" || typeof right === "boolean") {
    if (op === "==") return { ok: true, value: left === right };
    if (op === "!=") return { ok: true, value: left !== right };
    // Ordering needs numbers, so one boolean operand is always reported here.
    return typeof left === "boolean" ? numberOf(left, position, op) : numberOf(right, position, op);
  }

  const type = sharedType(left, right, position);
  if (!type.ok) return type;
  const a = convertTo(left, type.value, position);
  if (!a.ok) return a;
  const b = convertTo(right, type.value, position);
  if (!b.ok) return b;
  const x = a.value.value;
  const y = b.value.value;

  const result =
    op === "==" ? x === y
    : op === "!=" ? x !== y
    : op === "<" ? x < y
    : op === "<=" ? x <= y
    : op === ">" ? x > y
    : x >= y;
  return { ok: true, value: result };
}

/**
 * Reports whether two scalars are equal, comparing numbers by value whatever their types, as long as their types have a common type.
 * @param left The first scalar.
 * @param right The second scalar.
 * @returns True if they hold the same value.
 */
export function sameScalar(left: Operand, right: Operand): boolean {
  if (isVariantValue(left) || isVariantValue(right)) {
    return isVariantValue(left) && isVariantValue(right) && left.enum === right.enum && left.variant === right.variant;
  }
  if (typeof left === "boolean" || typeof right === "boolean") return left === right;
  if (commonType(left.type, right.type) === undefined) return false;
  return left.value === right.value;
}

/**
 * Converts a declared value to the number type its annotation names, so a plain integer takes that type.
 * @param annotation The annotation written after the name, if any.
 * @param value The value being declared.
 * @param position Zero-based source index of the declaration.
 * @returns Ok with the value to bind, or Err if it is outside the annotated type's range.
 */
export function annotatedValue(annotation: TypeAnnotation | undefined, value: Operand, position: number): Result<Operand, TuffError> {
  if (annotation === undefined || !isNum(value)) return { ok: true, value };
  const type = declaredOf(annotation.name);
  if (type === undefined || type === "Bool") return { ok: true, value };
  return convertTo(value, type, position);
}

