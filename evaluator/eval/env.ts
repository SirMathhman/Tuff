import type { Scalar } from "../ast/ast.ts";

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

/** What a binding holds: a scalar, an array, or a reference to another binding. */
export type Value = Scalar | ArrayValue | Reference;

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
