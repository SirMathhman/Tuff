/** A variable's storage. A reference value is the cell it points to. */
export interface Cell {
  /** The value currently stored. */
  value: Value;
}

/** A runtime value; undefined stands for "no value". */
export type Value = number | boolean | Cell | undefined;

/** Environment for variable bindings with lexical scoping support. */
export interface Environment {
  /** Map of variable names to their storage. */
  variables: Map<string, Cell>;
  /** Parent environment for nested scopes. */
  parent?: Environment;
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
 * Looks up a variable in the environment chain. The type checker guarantees the
 * name is declared.
 * @param env - The environment to search.
 * @param name - The variable name to find.
 * @returns The variable's cell.
 */
export function lookupCell(env: Environment, name: string): Cell {
  return env.variables.get(name) ?? lookupCell(env.parent!, name);
}
