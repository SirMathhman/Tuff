// Name resolution. A Scope holds the bindings of one block and links to the
// enclosing scope, so a name resolves to the innermost binding that declares it.

// A reference names the scope and variable it points at, so reads see its current value.
// A mutable reference ('&mut') also allows writes through it with '*NAME = expr;'.
export type Reference = {
  readonly scope: Scope;
  readonly name: string;
  readonly mutable: boolean;
};

// An element of a statically sized array: an integer, a boolean or a nested array.
export type Element = number | bigint | boolean | readonly Element[];

// An array held by a binding. Arrays are created only by literals and are never copied as values.
export type ArrayValue = readonly Element[];

export type Value = number | bigint | boolean | Reference | ArrayValue;

export const isReference = (value: Value): value is Reference => typeof value === "object" && !Array.isArray(value);

export const isArrayValue = (value: Value | Element): value is ArrayValue => Array.isArray(value);

export type Binding = {
  readonly value: Value;
  readonly mutable: boolean;
};

export type Scope = {
  readonly bindings: Map<string, Binding>;
  readonly parent: Scope | undefined;
};

export const newScope = (parent: Scope | undefined): Scope => ({ bindings: new Map(), parent });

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
