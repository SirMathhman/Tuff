import type { Result } from "../../core/result.ts";
import type { TuffError } from "../../core/tuff-error.ts";
import type { DeclaredType } from "../ast/annotation.ts";
import type { Expr } from "../ast/ast.ts";
import type { NumType } from "../ast/numeric.ts";

/** The type of a scalar value: a boolean, or a number type. */
export type ValueType = "boolean" | NumType;

/** The type of a fixed-length array: the type of every element, and how many there are. */
export interface ArrayType {
  /** Discriminant for array types. */
  kind: "array";
  /** The type of every element. */
  element: ValueType;
  /** The number of elements. */
  length: number;
}

/** The type of any value that a name can hold: a scalar, or an array. */
export type Type = ValueType | ArrayType;

/**
 * Reports whether a type is an array type.
 * @param type The type.
 * @returns True for an array type.
 */
export function isArrayType(type: Type): type is ArrayType {
  return typeof type === "object";
}

/**
 * Gives the value type that a declared type stands for: Bool is boolean, and a number type is itself.
 * @param type The type written in an annotation.
 * @returns The matching value type.
 */
export function valueTypeOf(type: DeclaredType): ValueType {
  return type === "Bool" ? "boolean" : type;
}

/**
 * Names the kind of a value for an error message: boolean, number for any number type, or array.
 * @param type The value's type.
 * @returns "boolean", "number" or "array".
 */
export function kindOf(type: Type): "boolean" | "number" | "array" {
  if (isArrayType(type)) return "array";
  return type === "boolean" ? "boolean" : "number";
}

/**
 * Names a type for an error message: boolean, number for Int, the suffix name of a fixed-width type, or an array type.
 * @param type The type.
 * @returns The name shown to the user.
 */
export function typeName(type: Type): string {
  if (isArrayType(type)) return `[${typeName(type.element)}; ${type.length}]`;
  if (type === "boolean") return "boolean";
  return type === "Int" ? "number" : type;
}

/** A name bound to a scalar of a fixed type. */
export interface ScalarBinding {
  /** Discriminant for scalar names. */
  kind: "scalar";
  /** Whether the name may be assigned, which requires let mut. */
  mutable: boolean;
  /** The type fixed by the declaration: a scalar, or an array. */
  type: Type;
}

/** A name bound to a reference to another name. */
export interface ReferenceBinding {
  /** Discriminant for reference names. */
  kind: "reference";
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Whether the reference was created with &mut. */
  refMutable: boolean;
  /** The name the reference points at. */
  target: StaticBinding;
}

/** A name as the validator sees it: a scalar of a fixed type, or a reference to another name. */
export type StaticBinding = ScalarBinding | ReferenceBinding;

/** Names declared by one block, keyed by name. */
export type StaticScope = Map<string, StaticBinding>;

/** The blocks enclosing a node, outermost first. */
export type Scopes = StaticScope[];

/** Checks an expression in its scopes and returns the type it produces. */
export type CheckExpr = (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>;

/**
 * Finds the static binding for a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The binding, or undefined if no enclosing block declares the name.
 */
export function lookupStatic(scopes: Scopes, name: string): StaticBinding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const binding = scopes[i]?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/**
 * Runs a check inside a new innermost scope, and removes the scope afterward whether or not the check failed.
 * @param scopes The enclosing blocks, outermost first.
 * @param run Checks the contents of the scope, receiving the scope so it can bind names.
 * @returns The result of run.
 */
export function withScope<T>(scopes: Scopes, run: (scope: StaticScope) => Result<T, TuffError>): Result<T, TuffError> {
  const scope: StaticScope = new Map();
  scopes.push(scope);
  const result = run(scope);
  scopes.pop();
  return result;
}
