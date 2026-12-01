import type { Expression } from "../ast.ts";

/**
 * A runtime value Tuff can hold.
 *
 * @purpose Booleans and integers are plain numbers; arrays are number sequences; functions are closures; structs are field records. Validation confines arrays to array literals and indexing, so every other operator sees a number.
 */
export type Value =
  | number
  | number[]
  | FunctionValue
  | StructValue
  | ScopeValue
  | ObjectValue;

/**
 * A function value: a body expression closed over its defining environment.
 *
 * @purpose Carries the parameters' names and the body so a call can bind arguments in a child scope that falls back to the captured environment, letting closures see later mutations of captured bindings.
 */
export interface FunctionValue {
  kind: "function";
  /** The function's declared name, recorded on its running frame for `NAME.this`. */
  name: string;
  params: string[];
  body: Expression;
  env: Env;
  /** Set when this closure is an object method, so its call frame resolves a bare `this` to the object. */
  objectValue?: ObjectValue;
}

/**
 * A struct value: a record of field values.
 *
 * @purpose Carries each field's value under its name so field access can read it; `kind` distinguishes it from a function value, which is also a non-array object.
 */
export interface StructValue {
  kind: "struct";
  fields: Map<string, Value>;
}

/**
 * A scope-snapshot value: the bindings visible at a bare `this`.
 *
 * @purpose Carries each binding's value under its name (nearest scope wins) so field access can read it back; `kind` distinguishes it from a struct value, which is also a non-array object.
 */
export interface ScopeValue {
  kind: "scope";
  fields: Map<string, Value>;
}

/**
 * An object value: a singleton with shared mutable state.
 *
 * @purpose Carries the body environment holding every member's live value (fields are raw values, methods are closures) so member access reads or calls it; every method call chains to this same environment, so mutations are visible across calls.
 */
export interface ObjectValue {
  kind: "object";
  name: string;
  env: Env;
}

/**
 * A single variable binding.
 *
 * @purpose Carries a variable's current value together with whether it may be reassigned.
 */
export interface Binding {
  value: Value;
  mutable: boolean;
}

/**
 * The variable environment during evaluation.
 *
 * @purpose Maps declared variable names to their bindings so references and assignments can be resolved; `parent` chains a function-call scope to the closure's captured environment.
 */
export interface Env {
  bindings: Map<string, Binding>;
  parent?: Env;
  /** The top-level environment, the target of `global.this` reads and writes. */
  root?: Env;
  /** The function whose running frame this environment belongs to, set on a call's fresh environment so a closure can later locate that frame via its capture chain. */
  frameName?: string;
  /** The object whose method body this environment belongs to, set on a method call's fresh environment so a bare `this` inside it yields the object. */
  objectValue?: ObjectValue;
}

/**
 * The evaluation context threaded through every rule.
 *
 * @purpose Carries the current variable environment; a `NAME.this` expression locates the named function's running frame by walking the environment chain, so no separate call stack is needed.
 */
export interface EvalContext {
  env: Env;
}
