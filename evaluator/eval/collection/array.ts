import { type Result } from "../../../core/result";
import { outOfBounds, type TuffError } from "../../../core/tuff-error";
import { declaredOf, type DeclaredType, type TypeAnnotation } from "../../ast/annotation";
import type { Expr, IndexExpr, Operand } from "../../ast/ast";
import { isNum } from "../../ast/atoms";
import { commonType, type NumType } from "../../ast/numeric";
import { type ArrayElement, type ArrayValue, type Env, type Evaluate, isArray, isFunction, isScalarValue, type Stored } from "../runtime/env";
import { convertTo } from "../runtime/operators";
import { defect, heldValue } from "./aggregate";

/**
 * Reports an array read where a single value is needed. The validator keeps arrays out of scalar expressions, so reaching
 * this means the AST is inconsistent.
 * @param position Zero-based source index of the array or name.
 * @param subject The array as written, such as Name "a" or The array literal.
 * @returns A failed Result describing the interpreter defect.
 */
export function arrayAsScalar(position: number, subject: string): Result<never, TuffError> {
  return defect(position, `${subject} cannot be used as a single value, because it is an array.`, "Read one element with name[index].");
}

/**
 * Finds the common type of a list of elements: a number type, or boolean for booleans.
 * @param scalars The elements.
 * @param position Zero-based source index of the array.
 * @returns Ok with the shared type, or Err if the elements do not share one.
 */
function sharedElementType(scalars: Operand[], position: number): Result<NumType | "boolean", TuffError> {
  let type: NumType | "boolean" | undefined;

  for (const scalar of scalars) {
    const next = isNum(scalar) ? scalar.type : "boolean";

    if (type === undefined) {
      type = next;
    } else if (type === "boolean" || next === "boolean") {
      if (type !== next) return defect(position, "The elements of an array mix booleans with numbers.", "Make every element the same kind.");
    } else {
      const shared = commonType(type, next);
      if (shared === undefined) return defect(position, "The elements of an array share no number type.", "Use elements that share a type.");
      type = shared;
    }
  }
  if (type === undefined) return defect(position, "An array has no elements to take a type from.", "Add an element to the array.");
  return { ok: true, value: type };
}

/**
 * Gives every element one type: the annotated type when there is one, otherwise the common type of the elements. A Bool array
 * keeps its elements as they are.
 * @param scalars The elements, as evaluated.
 * @param target The annotated element type, or undefined when the array has no annotation.
 * @param position Zero-based source index of the array.
 * @returns Ok with the converted array, or Err if an element is outside the type's range.
 */
export function convertElements(scalars: Operand[], target: DeclaredType | undefined, position: number): Result<ArrayValue, TuffError> {
  if (target === "Bool") return { ok: true, value: { kind: "array", elements: scalars } };
  const shared: Result<NumType | "boolean", TuffError> = target === undefined ? sharedElementType(scalars, position) : { ok: true, value: target };
  if (!shared.ok) return shared;
  if (shared.value === "boolean") return { ok: true, value: { kind: "array", elements: scalars } };

  const elements: Operand[] = [];

  for (const scalar of scalars) {
    if (!isNum(scalar)) return defect(position, "An array mixes booleans with numbers.", "Make every element the same kind.");
    const converted = convertTo(scalar, shared.value, position);
    if (!converted.ok) return converted;
    elements.push(converted.value);
  }
  return { ok: true, value: { kind: "array", elements } };
}

/**
 * Evaluates the value of an array, which is a literal, or a copy of an array that a name or field holds, converted to the annotated
 * element type when there is one.
 * @param value The value: an array literal, a name, or a field.
 * @param annotation The annotation of the array, if any.
 * @param position Zero-based source index of the declaration or field.
 * @param env The blocks being evaluated.
 * @param stored Evaluates each element of a literal, giving the value it stores.
 * @returns Ok with the new array, or Err describing the failure.
 */
export function arrayValueOf(value: Expr, annotation: TypeAnnotation | undefined, position: number, env: Env, stored: Stored): Result<ArrayValue, TuffError> {
  const target = annotation === undefined ? undefined : declaredOf(annotation.name);

  if (value.kind === "array") {
    const elements: ArrayElement[] = [];

    for (const element of value.elements) {
      const evaluated = stored(element);
      if (!evaluated.ok) return evaluated;
      if (!isScalarValue(evaluated.value) && !isFunction(evaluated.value)) return defect(position, "An array element is neither a scalar nor a function.", "Use scalars or functions as elements.");
      elements.push(evaluated.value);
    }
    return arrayOfElements(elements, target, position);
  }

  const held = heldValue(value, position, env);
  if (!held.ok) return held;
  if (!isArray(held.value)) return defect(position, "An array is declared from a value that is not an array.", "Check the declaration.");
  return arrayOfElements([...held.value.elements], target, position);
}

/**
 * Gives the elements of an array their type: scalars are converted as declared, and function values are kept as they are.
 * @param elements The elements, all scalars or all functions.
 * @param target The annotated scalar element type, or undefined when there is none.
 * @param position Zero-based source index of the array.
 * @returns Ok with the array, or Err if the elements cannot be converted.
 */
export function arrayOfElements(elements: ArrayElement[], target: DeclaredType | undefined, position: number): Result<ArrayValue, TuffError> {
  const scalars = elements.filter(isScalarValue);
  if (scalars.length === elements.length) return convertElements(scalars, target, position);
  return { ok: true, value: { kind: "array", elements } };
}

/**
 * Finds the array that an index is applied to: a name or field that holds an array.
 * @param expr The array expression.
 * @param position Zero-based source index of the element read.
 * @param env The blocks being evaluated.
 * @returns Ok with the array, or Err if the expression holds something else.
 */
export function arrayOf(expr: Expr, position: number, env: Env): Result<ArrayValue, TuffError> {
  const held = heldValue(expr, position, env);
  if (!held.ok) return held;
  if (!isArray(held.value)) return defect(position, "An index is applied to a value that is not an array.", "Check the declaration of the value.");
  return { ok: true, value: held.value };
}

/**
 * Finds the zero-based slot that an index selects, checking that it lies within the array.
 * @param array The array.
 * @param index The index's value.
 * @param position Zero-based source index of the index expression.
 * @returns Ok with the slot, or Err if the index is outside the array.
 */
export function slotOf(array: ArrayValue, index: Operand, position: number): Result<number, TuffError> {
  if (!isNum(index)) return defect(position, "An index is a boolean.", "Use a number as the index.");
  const slot = index.value;
  if (!Number.isInteger(slot) || slot < 0 || slot >= array.elements.length) return outOfBounds(position, slot, array.elements.length);
  return { ok: true, value: slot };
}

/**
 * Converts a value stored into a slot to the slot's type, as an assignment does. Booleans are stored as they are.
 * @param current The value the slot holds.
 * @param incoming The value assigned.
 * @param position Zero-based source index of the assignment.
 * @returns Ok with the value to store, or Err if it is outside the slot's type.
 */
export function storedScalar(current: Operand, incoming: Operand, position: number): Result<Operand, TuffError> {
  if (!isNum(current) || !isNum(incoming)) return { ok: true, value: incoming };
  return convertTo(incoming, current.type, position);
}

/**
 * Evaluates an element read, `base[index]`.
 * @param expr The element read.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the index.
 * @returns Ok with the element, or Err if the index is outside the array.
 */
export function elementRead(expr: IndexExpr, env: Env, evaluate: Evaluate): Result<Operand, TuffError> {
  const array = arrayOf(expr.base, expr.position, env);
  if (!array.ok) return array;
  const index = evaluate(expr.index);
  if (!index.ok) return index;

  const slot = slotOf(array.value, index.value, expr.position);
  if (!slot.ok) return slot;
  const element = array.value.elements[slot.value];
  if (element === undefined) return defect(expr.position, "The index selects no element.", "Check the array's length.");
  if (!isScalarValue(element)) return defect(expr.position, "The element is a function, not a single value.", "Read the element where a function value is expected.");
  return { ok: true, value: element };
}

/**
 * Reports whether an array holds function values, which its first element tells: every element of an array has one type.
 * @param array The array.
 * @returns True if the array's elements are functions.
 */
export function holdsFunctions(array: ArrayValue): boolean {
  const first = array.elements[0];
  return first !== undefined && isFunction(first);
}

/**
 * Evaluates an element read of an array of functions, `base[index]`, which gives the function the element holds.
 * @param expr The element read.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the index.
 * @returns Ok with the function, or Err if the index is outside the array.
 */
export function functionElementRead(expr: IndexExpr, env: Env, evaluate: Evaluate): Result<ArrayElement, TuffError> {
  const array = arrayOf(expr.base, expr.position, env);
  if (!array.ok) return array;
  const index = evaluate(expr.index);
  if (!index.ok) return index;

  const slot = slotOf(array.value, index.value, expr.position);
  if (!slot.ok) return slot;
  const element = array.value.elements[slot.value];
  if (element === undefined) return defect(expr.position, "The index selects no element.", "Check the array's length.");
  return { ok: true, value: element };
}
