import { type Result } from "../../core/result.ts";
import { type TuffError } from "../../core/tuff-error.ts";
import type { Expr, FieldDeclaration, Scalar } from "../ast/ast.ts";

/** A reference to another binding, created by `&name` or `&mut name`. */
export interface Reference {
  /** Discriminant for references. */
  kind: "reference";
  /** The binding the reference points at. Reading through it sees later assignments. */
  target: Binding;
  /** Whether the reference may be assigned through with `*name = ...;`. */
  mutable: boolean;
}

/** An array held by a binding: its elements, which all have one type. */
export interface ArrayValue {
  /** Discriminant for arrays. */
  kind: "array";
  /** The elements, in order. Element assignment replaces one of them. */
  elements: Scalar[];
}

/** A struct held by a binding: its name, and the value of each field. */
export interface StructValue {
  /** Discriminant for structs. */
  kind: "struct";
  /** The struct's name. */
  name: string;
  /** The field values, keyed by field name. Field assignment replaces one of them. */
  fields: Map<string, Value>;
}

/** A struct declared in a block. Its name is bound to it so that literals can give their fields their declared types. */
export interface Definition {
  /** Discriminant for struct declarations. */
  kind: "definition";
  /** The struct's name. */
  name: string;
  /** The fields as declared, with their types. */
  fields: FieldDeclaration[];
}

/** What a binding holds: a scalar, an array, a struct, a reference to another binding, or a struct declaration. */
export type Value = Scalar | ArrayValue | StructValue | Reference | Definition;

/** A value bound by a let declaration, at evaluation time. */
export interface Binding {
  /** The current value of the name. */
  value: Value;
}

/** Bindings declared by one block, keyed by name. */
export type Scope = Map<string, Binding>;

/** The blocks being evaluated, outermost first. */
export type Env = Scope[];

/**
 * Reports whether a held value is a reference rather than a scalar.
 * @param value The value to check.
 * @returns True if the value is a reference.
 */
export function isReference(value: Value): value is Reference {
  return typeof value === "object" && "kind" in value && value.kind === "reference";
}

/**
 * Reports whether a held value is an array.
 * @param value The value to check.
 * @returns True if the value is an array.
 */
export function isArray(value: Value): value is ArrayValue {
  return typeof value === "object" && "kind" in value && value.kind === "array";
}

/**
 * Reports whether a held value is a struct.
 * @param value The value to check.
 * @returns True if the value is a struct.
 */
export function isStruct(value: Value): value is StructValue {
  return typeof value === "object" && "kind" in value && value.kind === "struct";
}

/**
 * Reports whether a held value is a struct declaration.
 * @param value The value to check.
 * @returns True if the value is a struct declaration.
 */
export function isDefinition(value: Value): value is Definition {
  return typeof value === "object" && "kind" in value && value.kind === "definition";
}

/**
 * Reports whether a held value is a scalar, a number or a boolean, rather than an array, struct, reference or declaration.
 * @param value The value to check.
 * @returns True if the value is a scalar.
 */
export function isScalarValue(value: Value): value is Scalar {
  return typeof value === "boolean" || !("kind" in value);
}

/**
 * Finds the binding for a name, searching from the innermost block outward.
 * @param env The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The binding, or undefined if no enclosing block declares the name.
 */
export function lookup(env: Env, name: string): Binding | undefined {
  for (let i = env.length - 1; i >= 0; i--) {
    const binding = env[i]?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/** Evaluates one expression to a scalar, in the blocks and loop budget of the caller. */
export type Evaluate = (expr: Expr) => Result<Scalar, TuffError>;

