import type { Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { Err, Ok } from "../result.ts";
import { MAX_DEPTH } from "../depth.ts";

/** A boolean value wrapper to distinguish from numbers. */
export interface BooleanValue {
  /** The discriminant tag for this value type. */
  readonly kind: "boolean";
  /** The boolean value. */
  value: boolean;
}

/** A reference to a variable in an environment. */
export interface Reference {
  /** The environment containing the variable. */
  env: Environment;
  /** The variable name. */
  name: string;
  /** Whether this is a mutable reference. */
  mutable: boolean;
}

/** A variable binding with its value and mutability. */
export interface Binding {
  /** The value stored in this binding. */
  value: InternalValue;
  /** Whether this binding is mutable. */
  mutable: boolean;
}

/** Environment for variable bindings with lexical scoping support. */
export interface Environment {
  /** Map of variable names to their bindings. */
  variables: Map<string, Binding>;
  /** Parent environment for nested scopes. */
  parent?: Environment;
}

/** An internal value that can be a number, boolean, or reference. */
export type InternalValue = number | BooleanValue | Reference;

/** A fully collapsed reference pointing at the underlying variable slot. */
export interface ResolvedReference {
  /** The environment containing the underlying variable. */
  env: Environment;
  /** The underlying variable name. */
  name: string;
  /** Whether the underlying binding is mutable. */
  mutable: boolean;
}

/**
 * Type guard to check if a value is a BooleanValue.
 * @param value - The value to check.
 * @returns True if the value is a BooleanValue.
 */
export function isBoolean(value: InternalValue): value is BooleanValue {
  return typeof value === "object" && value !== null && "kind" in value && value.kind === "boolean";
}

/**
 * Creates a new empty environment.
 * @param parent - Optional parent environment for nested scopes.
 * @returns A fresh environment with no variables.
 */
export function createEnvironment(parent?: Environment): Environment {
  return { variables: new Map(), parent };
}

/**
 * Looks up a variable in the environment chain.
 * @param env - The environment to search.
 * @param name - The variable name to find.
 * @returns The variable binding or undefined if not found.
 */
export function lookupVariable(env: Environment, name: string): Binding | undefined {
  if (env.variables.has(name)) {
    return env.variables.get(name);
  }
  return env.parent ? lookupVariable(env.parent, name) : undefined;
}

/**
 * Collapses a chain of references into the single underlying variable slot.
 * Shared by reads, writes, and reference creation so all three paths traverse
 * chains identically. Mutability is derived from the underlying binding.
 * @param value - The value to resolve; must be a Reference.
 * @returns The resolved slot or a diagnostic error.
 */
export function resolveChain(value: Reference): Result<ResolvedReference, Diagnostic> {
  let current = value;
  // Bound the chain walk so a self-referential cycle cannot loop forever.
  for (let hops = 0; hops <= MAX_DEPTH; hops++) {
    const binding = lookupVariable(current.env, current.name);
    if (binding === undefined) {
      return Err({ message: `Dangling reference to '${current.name}'` });
    }
    if (typeof binding.value === "object" && binding.value !== null && "env" in binding.value) {
      current = binding.value as Reference;
      continue;
    }
    return Ok({ env: current.env, name: current.name, mutable: binding.mutable });
  }
  return Err({ message: `Reference chain too deep (max ${MAX_DEPTH})` });
}

/**
 * Resolves a value by following references until reaching a non-reference value.
 * @param value - The value to resolve.
 * @returns The resolved numeric value.
 */
export function resolveValue(value: InternalValue): Result<number, Diagnostic> {
  if (typeof value === "number") {
    return Ok(value);
  }
  if (isBoolean(value)) {
    return Err({ message: "Cannot dereference a boolean value" });
  }
  const resolved = resolveChain(value);
  if (!resolved.ok) return resolved;
  const binding = lookupVariable(resolved.value.env, resolved.value.name);
  if (binding === undefined) {
    return Err({ message: `Dangling reference to '${resolved.value.name}'` });
  }
  return resolveValue(binding.value);
}
