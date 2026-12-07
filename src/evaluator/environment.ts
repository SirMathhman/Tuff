import type { FunctionDeclNode } from "../parser/ast.ts";

/** A variable's storage. A reference value is the cell it points to. */
export interface Cell {
  /** The value currently stored. */
  value: Value;
}

/** A fixed-size array value: contiguous scalar element values. */
export type ArrayValue = (number | boolean)[];

/** A runtime value; undefined stands for "no value". */
export type Value = number | boolean | Cell | ArrayValue | undefined;

/** Environment for variable bindings with lexical scoping support. */
export interface Environment {
  /** Map of variable names to their storage. */
  variables: Map<string, Cell>;
  /** Parent environment for nested scopes. */
  parent?: Environment;
  /** How many calls are in flight to reach this environment. */
  depth: number;
  /** Declared functions, carried by the root environment only. */
  functions?: Map<string, FunctionDeclNode>;
}

/**
 * Creates a new empty environment.
 * @param parent - Optional parent environment for nested scopes.
 * @returns A fresh environment with no variables at its parent's call depth.
 */
export function createEnvironment(parent?: Environment): Environment {
  return { variables: new Map(), parent, depth: parent?.depth ?? 0 };
}

/**
 * Creates the environment of one in-flight call, one level deeper than the
 * caller and lexically nested inside it.
 * @param parent - The caller's environment.
 * @returns A fresh frame with no variables.
 */
export function createCallFrame(parent: Environment): Environment {
  return { variables: new Map(), parent, depth: parent.depth + 1 };
}

/**
 * Looks up a variable in the environment chain. The type checker guarantees the
 * name is declared.
 * @param env - The environment to search.
 * @param name - The variable name to find.
 * @returns The variable's cell.
 */
export function lookupCell(env: Environment, name: string): Cell {
  return env.variables.get(name) ?? lookupCell(env.parent!, name);
}

/**
 * Finds a declared function by walking toward the root environment, which
 * carries the function table. The type checker guarantees the name exists.
 * @param env - The environment to start from.
 * @param name - The function name to find.
 * @returns The declaration or undefined when the root has no such name.
 */
export function lookupFunction(env: Environment, name: string): FunctionDeclNode | undefined {
  for (let current: Environment | undefined = env; current; current = current.parent) {
    const found = current.functions?.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}
