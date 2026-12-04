import type { Result } from "../../../core/result";
import type { TuffError } from "../../../core/tuff-error";
import type { Expr } from "../../ast/ast";
import type { EnumType, ValueType, StructType, Type, FunctionBinding } from "../types/type-model";

/** A name bound to a value of a fixed type: a scalar, an array or a struct. */
export interface ScalarBinding {
  /** Discriminant for value names. */
  kind: "scalar";
  /** Whether the name may be assigned, which requires let mut. */
  mutable: boolean;
  /** The type fixed by the declaration. */
  type: Type;
}

/** A name bound to a reference to another name. */
export interface ReferenceBinding {
  /** Discriminant for reference names. */
  kind: "reference";
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Whether the reference was created with &mut. */
  refMutable: boolean;
  /** The name the reference points at. */
  target: StaticBinding;
}

/** A name as the validator sees it when it holds a value: a value of a fixed type, or a reference to another name. */
export type StaticBinding = ScalarBinding | ReferenceBinding;

/** A struct declared in a block. Its name is a type, not a value, so only literals and annotations use it. */
export interface DefinitionBinding {
  /** Discriminant for struct declarations. */
  kind: "definition";
  /** The struct's type. */
  type: StructType;
}

/** An enum declared in a block. Its name is a type, and its variants are reached as Name::Variant. */
export interface EnumBinding {
  /** Discriminant for enum declarations. */
  kind: "enumeration";
  /** The enum's type. */
  type: EnumType;
}

/** A module read by a program: its exports, each with the type of its value. Its name is a module, not a value. */
export interface ModuleBinding {
  /** Discriminant for module names. */
  kind: "module";
  /** The exports of the module, keyed by name. */
  exports: Map<string, ValueType>;
}

/** A function whose result type is being inferred from its body. A call of it inside that body is a recursive call, which is rejected. */
export interface PendingBinding {
  /** Discriminant for a function whose result type is not yet known. */
  kind: "pending";
}

/** Any name declared in a block: a value, a reference, a struct type, a function, a module or a function being inferred. */
export type StaticEntry = StaticBinding | DefinitionBinding | EnumBinding | FunctionBinding | ModuleBinding | PendingBinding;

/** Names declared by one block, keyed by name. */
export type StaticScope = Map<string, StaticEntry>;

/** The blocks enclosing a node, outermost first. */
export type Scopes = StaticScope[];

/** Checks an expression in its scopes and returns the value type it produces. */
export type CheckExpr = (expr: Expr, scopes: Scopes) => Result<ValueType, TuffError>;

/** Checks an expression in its scopes and returns its full type, which may be an array, a struct or a function. */
export type CheckTyped = (expr: Expr, scopes: Scopes) => Result<Type, TuffError>;

/**
 * Finds the value binding for a name, searching from the innermost block outward. A struct, enum or function declared under the name is
 * not a value, so finding one gives no binding.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The binding, or undefined if no enclosing block declares a value under the name.
 */
export function lookupStatic(scopes: Scopes, name: string): StaticBinding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry.kind === "definition" || entry.kind === "function" || entry.kind === "enumeration" || entry.kind === "module" || entry.kind === "pending" ? undefined : entry;
  }
  return undefined;
}

/**
 * Finds the enum declared under a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The enum type, or undefined if the innermost declaration of the name is not an enum.
 */
export function lookupEnum(scopes: Scopes, name: string): EnumType | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry.kind === "enumeration" ? entry.type : undefined;
  }
  return undefined;
}

/**
 * Finds the module read under a name, searching from the innermost block outward. A value declared under the same name shadows it.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The module, or undefined if the innermost declaration of the name is not a module.
 */
export function lookupModule(scopes: Scopes, name: string): ModuleBinding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry.kind === "module" ? entry : undefined;
  }
  return undefined;
}

/**
 * Finds the function declared under a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The function, or undefined if the innermost declaration of the name is not a function.
 */
export function lookupFunction(scopes: Scopes, name: string): FunctionBinding | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry.kind === "function" ? entry : undefined;
  }
  return undefined;
}

/**
 * Finds the struct type declared under a name, searching from the innermost block outward.
 * @param scopes The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The struct type, or undefined if the innermost declaration of the name is not a struct.
 */
export function lookupDefinition(scopes: Scopes, name: string): StructType | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const entry = scopes[i]?.get(name);
    if (entry !== undefined) return entry.kind === "definition" ? entry.type : undefined;
  }
  return undefined;
}

/**
 * Runs a check inside a new innermost scope, and removes the scope afterward whether or not the check failed.
 * @param scopes The enclosing blocks, outermost first.
 * @param run Checks the contents of the scope, receiving the scope so it can bind names.
 * @returns The result of run.
 */
export function withScope<T>(scopes: Scopes, run: (scope: StaticScope) => Result<T, TuffError>): Result<T, TuffError> {
  const scope: StaticScope = new Map();
  scopes.push(scope);
  const result = run(scope);
  scopes.pop();
  return result;
}
