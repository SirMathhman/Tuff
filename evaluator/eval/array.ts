import { type Result } from "../../core/result.ts";
import { internalError, outOfBounds, type TuffError } from "../../core/tuff-error.ts";
import type { DeclaredType } from "../ast/annotation.ts";
import type { AssignIndexStatement, Expr, IndexExpr, LetStatement, Scalar } from "../ast/ast.ts";
import { commonType, type NumType } from "../ast/numeric.ts";
import { type ArrayValue, type Env, isArray, lookup } from "./env.ts";
import { convertTo } from "./operators.ts";

/** Evaluates one expression to a scalar, in the blocks and loop budget of the caller. */
export type Evaluate = (expr: Expr) => Result<Scalar, TuffError>;

/**
 * Reports a state that the validator should have ruled out, so the interpreter itself is wrong.
 * @param position Zero-based source index of the node that reached the state.
 * @param message What went wrong.
 * @param fix How the AST would be consistent.
 * @returns A failed Result describing the interpreter defect.
 */
function defect(position: number, message: string, fix: string): Result<never, TuffError> {
  return internalError(position, {
    message,
    context: `the node at position ${position}`,
    why: "The validator checks arrays before evaluation, so this state should not be reachable; this means the AST is inconsistent.",
    fix,
  });
}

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
 * Finds the array that a name holds.
 * @param env The blocks being evaluated.
 * @param name The name.
 * @param position Zero-based source index of the name.
 * @returns Ok with the array, or Err if the name is unbound or holds no array.
 */
function arrayNamed(env: Env, name: string, position: number): Result<ArrayValue, TuffError> {
  const binding = lookup(env, name);

  if (binding === undefined || !isArray(binding.value)) {
    return defect(position, `Name "${name}" does not hold an array when it is used as one.`, `Declare "${name}" as an array with let.`);
  }
  return { ok: true, value: binding.value };
}

/**
 * Finds the common type of a list of elements: a number type, or boolean for booleans.
 * @param scalars The elements.
 * @param position Zero-based source index of the array.
 * @returns Ok with the shared type, or Err if the elements do not share one.
 */
function sharedElementType(scalars: Scalar[], position: number): Result<NumType | "boolean", TuffError> {
  let type: NumType | "boolean" | undefined;

  for (const scalar of scalars) {
    const next = typeof scalar === "boolean" ? "boolean" : scalar.type;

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
function convertElements(scalars: Scalar[], target: DeclaredType | undefined, position: number): Result<ArrayValue, TuffError> {
  if (target === "Bool") return { ok: true, value: { kind: "array", elements: scalars } };
  const shared: Result<NumType | "boolean", TuffError> = target === undefined ? sharedElementType(scalars, position) : { ok: true, value: target };
  if (!shared.ok) return shared;
  if (shared.value === "boolean") return { ok: true, value: { kind: "array", elements: scalars } };

  const elements: Scalar[] = [];

  for (const scalar of scalars) {
    if (typeof scalar === "boolean") return defect(position, "An array mixes booleans with numbers.", "Make every element the same kind.");
    const converted = convertTo(scalar, shared.value, position);
    if (!converted.ok) return converted;
    elements.push(converted.value);
  }
  return { ok: true, value: { kind: "array", elements } };
}

/**
 * Reports whether a declaration's value is an array: an array literal, or a name that holds an array.
 * @param value The declared value.
 * @param env The blocks being evaluated.
 * @returns True if the value is an array.
 */
export function isArrayValue(value: Expr, env: Env): boolean {
  if (value.kind === "array") return true;
  if (value.kind !== "name") return false;
  const binding = lookup(env, value.name);
  return binding !== undefined && isArray(binding.value);
}

/**
 * Evaluates the value of a let declaration that is an array: a literal, or a copy of an array name, converted to the
 * annotated element type when there is one.
 * @param statement The let statement.
 * @param value The declared value, which is an array.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates each element.
 * @returns Ok with the new array, or Err describing the failure.
 */
export function arrayDeclaration(statement: LetStatement, value: Expr, env: Env, evaluate: Evaluate): Result<ArrayValue, TuffError> {
  const target = statement.annotation?.type;

  if (value.kind === "name") {
    const source = arrayNamed(env, value.name, value.position);
    if (!source.ok) return source;
    return convertElements([...source.value.elements], target, statement.position);
  }
  if (value.kind !== "array") return defect(statement.position, `"${statement.name}" is declared as an array but its value is not one.`, "Check the declaration.");

  const scalars: Scalar[] = [];

  for (const element of value.elements) {
    const evaluated = evaluate(element);
    if (!evaluated.ok) return evaluated;
    scalars.push(evaluated.value);
  }
  return convertElements(scalars, target, statement.position);
}

/**
 * Finds the zero-based slot that an index selects, checking that it lies within the array.
 * @param array The array.
 * @param index The index's value.
 * @param position Zero-based source index of the index expression.
 * @returns Ok with the slot, or Err if the index is outside the array.
 */
function slotOf(array: ArrayValue, index: Scalar, position: number): Result<number, TuffError> {
  if (typeof index === "boolean") return defect(position, "An index is a boolean.", "Use a number as the index.");
  const slot = index.value;
  if (!Number.isInteger(slot) || slot < 0 || slot >= array.elements.length) return outOfBounds(position, slot, array.elements.length);
  return { ok: true, value: slot };
}

/**
 * Evaluates an element read, `name[index]`.
 * @param expr The element read.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the index.
 * @returns Ok with the element, or Err if the index is outside the array.
 */
export function elementRead(expr: IndexExpr, env: Env, evaluate: Evaluate): Result<Scalar, TuffError> {
  const array = arrayNamed(env, expr.name, expr.position);
  if (!array.ok) return array;
  const index = evaluate(expr.index);
  if (!index.ok) return index;

  const slot = slotOf(array.value, index.value, expr.position);
  if (!slot.ok) return slot;
  const element = array.value.elements[slot.value];
  if (element === undefined) return defect(expr.position, "The index selects no element.", "Check the array's length.");
  return { ok: true, value: element };
}

/**
 * Evaluates an element assignment, `name[index] = value;`, converting the value to the element's type.
 * @param statement The assignment.
 * @param env The blocks being evaluated.
 * @param evaluate Evaluates the index and the value.
 * @returns Ok when the element is stored, or Err describing the failure.
 */
export function elementWrite(statement: AssignIndexStatement, env: Env, evaluate: Evaluate): Result<null, TuffError> {
  const array = arrayNamed(env, statement.name, statement.position);
  if (!array.ok) return array;
  const index = evaluate(statement.index);
  if (!index.ok) return index;
  const value = evaluate(statement.value);
  if (!value.ok) return value;

  const slot = slotOf(array.value, index.value, statement.position);
  if (!slot.ok) return slot;
  const current = array.value.elements[slot.value];
  if (current === undefined) return defect(statement.position, "The index selects no element.", "Check the array's length.");

  if (typeof current === "boolean" || typeof value.value === "boolean") {
    array.value.elements[slot.value] = value.value;
    return { ok: true, value: null };
  }
  const converted = convertTo(value.value, current.type, statement.position);
  if (!converted.ok) return converted;
  array.value.elements[slot.value] = converted.value;
  return { ok: true, value: null };
}
