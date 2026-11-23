import { type FunctionDecl, type StructDecl } from "../ast.ts";
import { type SType } from "../types.ts";

/**
 * One binding the checker tracks: its static type, whether it is mut, and whether its type was annotated.
 */
export interface Frame {
  /** The name the binding was declared with. */
  name: string;
  /** The static type of the binding. */
  type: SType;
  /** True when the binding was declared with mut. */
  mutable: boolean;
  /** True when the binding was declared with an annotation, which also fixes its array length. */
  annotated: boolean;
  /** True for a function declared among statements, which can only be called by name. */
  callOnly: boolean;
  /** How many bindings the chain holds up to and including this one. */
  depth: number;
  /** The enclosing binding, or undefined for the outermost one. */
  parent: Frame | undefined;
}

/**
 * The return target of the code being checked: none where return is an error, or the enclosing function's result type.
 */
export type ReturnTarget = NoReturn | FunctionReturn;

/**
 * Code where a return statement is an error, such as the top level or an expression block.
 */
export interface NoReturn {
  /** The discriminant: always "none". */
  kind: "none";
}

/**
 * Code directly inside a function body, where a return statement gives the call's value.
 */
export interface FunctionReturn {
  /** The discriminant: always "function". */
  kind: "function";
  /** The declared result type, or undefined when the declaration omits its return type. */
  returns: SType | undefined;
}

/**
 * The static environment of the code being checked.
 */
export interface Env {
  /** The innermost binding, or undefined when no binding is visible. */
  frame: Frame | undefined;
  /** The struct declarations of the program. */
  structs: Map<string, StructDecl>;
  /** The function declarations a call may name from here. */
  functions: FunctionDecl[];
  /** Where a return statement would leave to. */
  target: ReturnTarget;
  /** The result type of each function declared before this point, by name. */
  returnTypes: Map<string, SType>;
}

/**
 * Adds a binding to an environment.
 * @param env - The environment to extend.
 * @param name - The name the binding is declared with.
 * @param type - The static type of the binding.
 * @param mutable - True when the binding is declared with mut.
 * @param annotated - True when the binding is declared with an annotation.
 * @param callOnly - True for a function declared among statements, which can only be called.
 * @returns The extended environment.
 */
export function bind(env: Env, name: string, type: SType, mutable: boolean, annotated: boolean, callOnly = false): Env {
  return { ...env, frame: { name, type, mutable, annotated, callOnly, depth: depthOf(env) + 1, parent: env.frame } };
}

/**
 * The number of bindings in an environment's chain.
 * @param env - The environment to measure.
 * @returns The depth of its innermost binding, or 0 when none is visible.
 */
export function depthOf(env: Env): number {
  return env.frame?.depth ?? 0;
}

/**
 * Finds the innermost binding of a name.
 * @param env - The environment to search.
 * @param name - The name to find.
 * @returns The binding, or undefined when the name is not bound.
 */
export function lookupFrame(env: Env, name: string): Frame | undefined {
  let current = env.frame;

  while (current !== undefined && current.name !== name) {
    current = current.parent;
  }

  return current;
}

/**
 * The bindings visible from an environment, innermost first, with an inner binding hiding an outer one of the same name.
 * @param env - The environment to read.
 * @returns The visible bindings.
 */
export function visibleFrames(env: Env): Frame[] {
  const found: Frame[] = [];
  const names = new Set<string>();
  let current = env.frame;

  while (current !== undefined) {
    if (!names.has(current.name)) {
      names.add(current.name);
      found.push(current);
    }

    current = current.parent;
  }

  return found;
}

/**
 * Changes the return target of an environment.
 * @param env - The environment to change.
 * @param target - The new return target.
 * @returns The environment with that target.
 */
export function withTarget(env: Env, target: ReturnTarget): Env {
  return { ...env, target };
}
