import { type Annotation, type ScalarAnnotation, type StructDecl, type Expr, PLAIN_NUMBER_DEFAULT } from "../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../errors.ts";
import { type Cell, type Scope, type Value, isFunction, isInteger, isRecord, matchesType, sameType, signatureMatches, typeName } from "./values.ts";
import { fromAnnotation } from "../types.ts";
import { undefinedNameAt, useAfterMoveAt } from "../error-builders.ts";

/**
 * Finds the innermost binding named name in the scope chain.
 * @param name - The name to find.
 * @param scope - The scope to search from.
 * @returns The binding's scope, or undefined when the name is not declared.
 */
export function lookup(name: string, scope: Scope | undefined): Scope | undefined {
  let current = scope;

  while (current !== undefined && current.name !== name) {
    current = current.parent;
  }

  return current;
}

// The cell of a name that is declared and not moved.
/**
 * The cell of a name that is declared and not moved.
 * @param name - The name to find.
 * @param where - The token that uses the name.
 * @param scope - The scope to search from.
 * @returns The cell, or an UndefinedName or UseAfterMove error.
 */
export function findCell(
  name: string,
  where: ErrorWhere,
  scope: Scope | undefined,
): Result<Cell, TuffError> {
  const found = lookup(name, scope);

  if (found === undefined) {
    return undefinedNameAt(where);
  }

  if (found.cell.moved) {
    return useAfterMoveAt(where);
  }

  return ok(found.cell);
}

// A let annotation matches a value of exactly its type: a sized integer of that type, or a boolean for Bool.
/**
 * A let annotation matches a value of exactly its type: a sized integer of that type, or a boolean for Bool.
 * @param value - The value to test.
 * @param annotation - The scalar type it must have.
 * @returns True when the value has exactly that type.
 */
export function matchesScalar(value: Value, annotation: ScalarAnnotation): boolean {
  if (annotation === "Bool") {
    return typeof value === "boolean";
  }

  return isInteger(value) && value.type === annotation;
}

// An array annotation matches an array of exactly its length whose elements all match its element type.
/**
 * Reports whether a value matches an annotation of any kind, including array, struct, and function types.
 * @param value - The value to test.
 * @param annotation - The type it must have.
 * @returns True when the value matches the annotation.
 */
export function matchesAnnotation(value: Value, annotation: Annotation): boolean {
  if (typeof annotation === "string" || annotation.kind === "array") {
    return matchesType(value, fromAnnotation(annotation, new Map()));
  }

  if (annotation.kind === "struct") {
    return isRecord(value) && value.struct === annotation.name;
  }

  if (annotation.kind === "function") {
    return isFunction(value) && signatureMatches(value.decl, annotation, value.result);
  }

  return matchesType(value, fromAnnotation(annotation, new Map()));
}

/**
 * Names an annotation for error messages.
 * @param annotation - The annotation to name.
 * @returns A phrase such as a I32, [Bool; 3], Point, or &(I32) => I32.
 */
export function annotationName(annotation: Annotation): string {
  if (typeof annotation === "string") {
    return `a ${annotation}`;
  }

  if (annotation.kind === "struct") {
    return `a ${annotation.name}`;
  }

  if (annotation.kind === "function") {
    return `&(${annotation.params.join(", ")}) => ${annotation.returns}`;
  }

  return `[${annotation.element}; ${annotation.length}]`;
}

// A binding with an annotation keeps it, so an assignment must match the annotation, not just the old element type.
/**
 * A binding with an annotation keeps it, so an assignment must match the annotation, not just the old element type.
 * @param cell - The binding's storage.
 * @param value - The value being assigned.
 * @returns True when the binding accepts the value.
 */
export function acceptsValue(cell: Cell, value: Value): boolean {
  if (cell.annotation !== undefined) {
    return matchesAnnotation(value, cell.annotation);
  }

  // A plain number is I32 by default, so a plain-number binding also accepts an I32 value.
  return sameType(cell.value, value) || (typeof cell.value === "number" && isInteger(value) && value.type === PLAIN_NUMBER_DEFAULT);
}

/**
 * Names the type a binding expects, for error messages.
 * @param cell - The binding's storage.
 * @returns The annotation's name when the binding is annotated, otherwise the type of its current value.
 */
export function expectedName(cell: Cell): string {
  return cell.annotation === undefined
    ? typeName(cell.value)
    : annotationName(cell.annotation);
}

// The struct and function declarations are kept on the outermost scope of the program.
/**
 * The struct and function declarations are kept on the outermost scope of the program.
 * @param scope - The scope to start from.
 * @returns The outermost scope of the chain, or undefined when there is no scope.
 */
export function outermost(scope: Scope | undefined): Scope | undefined {
  let current = scope;

  while (current !== undefined && current.parent !== undefined) {
    current = current.parent;
  }

  return current;
}

/**
 * The struct declarations visible from a scope, keyed by name.
 * @param scope - The scope to start from.
 * @returns The struct table of the program, or an empty table.
 */
export function structTableOf(scope: Scope | undefined): Map<string, StructDecl> {
  return outermost(scope)?.structs ?? new Map<string, StructDecl>();
}

export type EvalRule = (
  expr: Expr,
  scope: Scope | undefined,
) => Result<Value, TuffError>;
