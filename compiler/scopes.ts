import type { ElementKind } from "./kinds.ts";
import type {
  ArrayType,
  FunctionDeclaration,
  MutRefType,
  SharedRefType,
  Tag,
  TypeName,
} from "./ast.ts";

/**
 * A reference to a variable at some scope depth (-1 for host/global
 * bindings, which never die). A mutable reference can additionally be
 * assigned through. borrowedFrom names the variable the reference borrows
 * when it borrows one, so an annotation check can resolve the pointee
 * through the reference; a snapshot of a non-variable borrows no variable.
 */
export interface Reference {
  depth: number;
  mutable: boolean;
  borrowedFrom: string | undefined;
}

/** A value type: undefined for a plain value, or a reference. */
export type ValueType = undefined | Reference;

/**
 * A name's state in a scope: where it was declared, what it holds, whether
 * it can be assigned, and the type information the checker and emitter
 * track for it — its array element kind, its numeric tag, and the type
 * annotation its let binding carried, if any. A name bound to a function
 * declaration carries the declaration instead of value state.
 */
export interface Binding {
  depth: number;
  type: ValueType;
  mutable: boolean;
  arrayKind: ElementKind | undefined;
  tag: Tag | undefined;
  /** The let binding's type annotation, or undefined when unannotated. */
  annotation: TypeName | ArrayType | MutRefType | SharedRefType | undefined;
  /** The function declaration when this name is a function, else undefined. */
  functionDecl: FunctionDeclaration | undefined;
}

/**
 * Resolve a name to its binding, searching the scope stack from the
 * innermost scope outward.
 * @param name - the name to resolve
 * @param scopes - the scope stack, innermost last
 * @returns the binding, or undefined when no scope declares the name
 */
export function lookup(
  name: string,
  scopes: Map<string, Binding>[]
): Binding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    const binding = scope?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}