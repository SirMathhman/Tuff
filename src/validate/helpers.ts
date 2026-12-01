import type { FunctionParam, FunctionDef, StructDef } from "../ast.ts";
import { typeNameToTuffType, type TypeAnnotation } from "../ast.ts";
import {
  isArrayType,
  isFnScopeType,
  isIntType,
  isObjectType,
  isScopeType,
  isStructType,
  scopeTypesEqual,
  type BindingTable,
  type StructTable,
  type TuffType,
} from "./types.ts";

/**
 * Reports whether an actual type satisfies an expected annotation.
 *
 * @param actual - The type produced by an expression.
 * @param expected - The type declared by an annotation.
 * @returns True when `actual` may stand in for `expected`; a missing length on the actual side is a wildcard that matches any declared length, while two declared lengths must agree. A fixed-width integer satisfies plain `int` (it is a subtype), but plain `int` does not satisfy a narrower width.
 * @purpose Answers "does this initializer satisfy that annotation?" at the let-annotation check, where an inferred array literal (no length) must be accepted against a declared `[Element; Length]` and a suffixed literal against a plain `Int`.
 */
export function typesSatisfy(actual: TuffType, expected: TuffType): boolean {
  if (isArrayType(actual) && isArrayType(expected)) {
    const lengthsMatch =
      actual.length === undefined ||
      expected.length === undefined ||
      actual.length === expected.length;
    return lengthsMatch && typesSatisfy(actual.element, expected.element);
  }
  if (isStructType(actual) && isStructType(expected)) {
    return actual.name === expected.name;
  }
  // A snapshot satisfies another only when both captured the same bindings, so
  // a field read through one sees exactly the names visible there.
  if (isScopeType(actual) && isScopeType(expected)) {
    return scopeTypesEqual(actual, expected);
  }
  // A function-scope snapshot satisfies another only when both name the same
  // function; the frame's contents are resolved at runtime.
  if (isFnScopeType(actual) && isFnScopeType(expected)) {
    return actual.fnName === expected.fnName;
  }
  // An object satisfies another only when both name the same singleton, so a
  // self-returning method chains onto exactly the object it belongs to.
  if (isObjectType(actual) && isObjectType(expected)) {
    return actual.name === expected.name;
  }
  if (actual === expected) {
    return true;
  }
  // A fixed-width integer is a subtype of plain int; the reverse is not.
  return expected === "int" && isIntType(actual);
}

/**
 * Resolves a let annotation to its inferred type.
 *
 * @param annotation - The annotation parsed from source.
 * @returns The {@link TuffType} the initializer must match; an array annotation carries its declared length.
 * @purpose Gives the let check one place to turn either annotation form into a comparable type.
 */
export function annotationToTuffType(annotation: TypeAnnotation): TuffType {
  if (typeof annotation === "string") {
    return typeNameToTuffType[annotation];
  }
  if ("element" in annotation) {
    return {
      kind: "array",
      element: typeNameToTuffType[annotation.element],
      length: annotation.length,
    };
  }
  return { kind: "struct", name: annotation.name };
}

/**
 * Builds the binding table a function body sees.
 *
 * @param bindings - The enclosing bindings.
 * @param params - The function's parameters.
 * @returns A copy of the enclosing bindings plus the parameters.
 * @purpose Gives a function body its parameters without mutating the enclosing table.
 */
export function paramTable(
  bindings: BindingTable,
  params: FunctionParam[],
): BindingTable {
  const table = new Map(bindings);
  for (const param of params) {
    table.set(param.name, {
      type: typeNameToTuffType[param.type],
      mutable: false,
    });
  }
  return table;
}

/**
 * Builds the binding table a function body sees.
 *
 * @param bindings - The enclosing bindings.
 * @param params - The function's parameters.
 * @returns A copy of the enclosing bindings plus the parameters.
 * @purpose Gives a function body its parameters without mutating the enclosing table.
 */

/**
 * Reads the scope type an un-annotated function returns when its body visibly ends in `this` or `NAME.this`.
 *
 * @param statement - The function definition without a return annotation.
 * @returns The open-ended function-scope type, or undefined when the tail is not a scope expression.
 * @purpose Lets calls resolve the function's return type before its body is validated.
 */
export function syntacticScopeType(
  statement: FunctionDef,
): TuffType | undefined {
  const body = statement.body;
  const tail = body.kind === "block" ? body.tail : body;
  if (tail === null || tail.kind !== "scope" || tail.global === true) {
    return undefined;
  }
  // A 'Name::this' tail names the singleton itself, known up front.
  if (tail.objectName !== undefined) {
    return { kind: "object", name: tail.objectName };
  }
  return { kind: "fn_scope", fnName: tail.fnName ?? statement.name };
}

/**
 * Registers a struct definition in the struct table, resolving each field's
 * annotation to its inferred type.
 *
 * @param statement - The struct definition to register.
 * @param structs - The struct table to add it to.
 * @purpose Gives literals, annotations, and `is` checks one place to look up a struct's fields.
 */
export function registerStruct(
  statement: StructDef,
  structs: StructTable,
): void {
  const fields = new Map<string, TuffType>();
  const mutableFields = new Set<string>();
  for (const field of statement.fields) {
    fields.set(field.name, annotationToTuffType(field.type));
    if (field.mutable) {
      mutableFields.add(field.name);
    }
  }
  structs.set(statement.name, { fields, mutableFields });
}
