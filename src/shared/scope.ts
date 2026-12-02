// Name resolution. A Scope holds the bindings, functions and struct declarations of one block and links to the
// enclosing scope, so a name resolves to the innermost declaration that binds it.
import type { ValueNode, FnParam } from "./ast";
import type { StructType, Ty } from "./types";

// A reference names the scope and variable it points at, so reads see its current value.
// A mutable reference ('&mut') also allows writes through it with '*NAME = expr;'.
export type Reference = {
  readonly scope: Scope;
  readonly name: string;
  readonly mutable: boolean;
};

// A struct value: the struct type it was built from, and the value of each field.
// A struct's fields, and for a struct made by a bare 'this', the block it came from, whose functions are its members. The
// block is not called 'scope', since a value with a scope is taken for a reference. A struct made by a skipped call has no
// block, since a skipped call runs nothing.
export type StructValue = { readonly type: StructType; readonly values: Readonly<Record<string, Value>>; readonly block?: Scope };

// An element of a statically sized array: an integer, a boolean, a nested array or a struct.
export type Element = number | bigint | boolean | readonly Element[] | StructValue;

// An array held by a binding. Arrays are created only by literals and are never copied as values.
export type ArrayValue = readonly Element[];

export type Value = number | bigint | boolean | Reference | ArrayValue | StructValue;

export const isReference = (value: Value): value is Reference => typeof value === "object" && "scope" in value;

export const isStructValue = (value: Value | Element): value is StructValue =>
  typeof value === "object" && !Array.isArray(value) && "type" in value;

export const isArrayValue = (value: Value | Element): value is ArrayValue => Array.isArray(value);

export type Binding = {
  readonly value: Value;
  readonly mutable: boolean;
};

// A function as declared: its parameters, its return type if written, its body, and the scope it was declared in.
// Its body sees that scope's bindings as they are when it is called.
export type FunctionDef = {
  readonly params: readonly FnParam[];
  readonly returnType: Ty | undefined;
  readonly body: ValueNode;
  readonly scope: Scope;
};

export type Scope = {
  readonly bindings: Map<string, Binding>;
  readonly functions: Map<string, FunctionDef>;
  readonly structs: Map<string, StructType>;
  readonly parent: Scope | undefined;
  // Set on the scope of a call's parameters: the function's name, and whether its body is a block, which is the scope
  // directly inside this one. 'Outer.this' finds the body through it.
  owner?: { readonly name: string; readonly block: boolean };
};

// The scope a function's body runs in, which 'NAME.this' names: the block directly inside the parameter scope when the body
// is a block, and the parameter scope otherwise. The checker and the evaluator both use this rule.
export function bodyScope<T>(block: boolean, parameters: T, inner: T): T {
  return block ? inner : parameters;
}

export const newScope = (parent: Scope | undefined): Scope => ({
  bindings: new Map(),
  functions: new Map(),
  structs: new Map(),
  parent,
});

// Finds the innermost scope, starting at the given one, that binds the name.
export function findBinding(
  scope: Scope,
  name: string,
): { scope: Scope; binding: Binding } | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return { scope: current, binding };
    current = current.parent;
  }
  return undefined;
}

// Finds the innermost function of the given name, starting at the given scope.
export function findFunction(scope: Scope, name: string): FunctionDef | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const fn = current.functions.get(name);
    if (fn !== undefined) return fn;
    current = current.parent;
  }
  return undefined;
}

// Finds the innermost struct declaration of the given name, starting at the given scope.
export function findStruct(scope: Scope, name: string): StructType | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const struct = current.structs.get(name);
    if (struct !== undefined) return struct;
    current = current.parent;
  }
  return undefined;
}

// Whether the scope is the given scope or lies inside it.
export function isWithin(scope: Scope, outer: Scope): boolean {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    if (current === outer) return true;
    current = current.parent;
  }
  return false;
}
