import type { Result } from "../../../core/result";
import type { TuffError } from "../../../core/tuff-error";
import type { DeclaredType } from "../../ast/annotation";
import type { Expr } from "../../ast/ast";
import type { NumType } from "../../ast/numeric";

/** The type of a scalar value: a boolean, or a number type. */
export type ScalarType = "boolean" | NumType;

/** The type of an enum: its name, and its variants in declaration order. Two enum types are the same when their names match. */
export interface EnumType {
  /** Discriminant for enum types. */
  kind: "enum";
  /** The name the enum was declared with. */
  name: string;
  /** The variant names, in declaration order. */
  variants: string[];
}

/** The type of a value that an expression produces: a scalar, or a value of an enum. */
export type ValueType = ScalarType | EnumType;

/** The type of a fixed-length array: the type of every element, and how many there are. Enum values are not stored in arrays. */
export interface ArrayType {
  /** Discriminant for array types. */
  kind: "array";
  /** The type of every element. */
  element: ScalarType | FunctionType;
  /** The number of elements. */
  length: number;
}

/** One field of a struct type: its type, and whether the declaration marked it mut. */
export interface StructField {
  /** The type of the field. */
  type: Type;
  /** Whether the field may be assigned, which also requires the struct's name to be let mut. */
  mutable: boolean;
}

/** The type of a struct: its name, and its fields by name. */
export interface StructType {
  /** Discriminant for struct types. */
  kind: "struct";
  /** The name the struct was declared with. */
  name: string;
  /** The fields, keyed by name. */
  fields: Map<string, StructField>;
  /** For a record of a block, the functions that the block declares, keyed by name. A method call reaches one of them. Absent for a declared struct. */
  functions?: Map<string, FunctionBinding>;
}

/** The type of a function value: the type of each parameter, and of the result. Parameters and results are never references. */
export interface FunctionType {
  /** Discriminant for function types. */
  kind: "function-type";
  /** The types of the parameters, in order. */
  params: Type[];
  /** The type of the result. */
  result: Type;
}

/** The type of any value that a name can hold: a scalar, an enum value, an array, a struct or a function. */
export type Type = ValueType | ArrayType | StructType | FunctionType;

/**
 * Reports whether a type is a function type.
 * @param type The type.
 * @returns True for a function type.
 */
export function isFunctionType(type: Type): type is FunctionType {
  return typeof type === "object" && type.kind === "function-type";
}

/**
 * Reports whether a type is an array type.
 * @param type The type.
 * @returns True for an array type.
 */
export function isArrayType(type: Type): type is ArrayType {
  return typeof type === "object" && type.kind === "array";
}

/**
 * Reports whether a type is a struct type.
 * @param type The type.
 * @returns True for a struct type.
 */
export function isStructType(type: Type): type is StructType {
  return typeof type === "object" && type.kind === "struct";
}

/**
 * Reports whether a type is an enum type.
 * @param type The type.
 * @returns True for an enum type.
 */
export function isEnumType(type: Type): type is EnumType {
  return typeof type === "object" && type.kind === "enum";
}

/**
 * Gives the value type that a declared type stands for: Bool is boolean, and a number type is itself.
 * @param type The type written in an annotation.
 * @returns The matching value type.
 */
export function valueTypeOf(type: DeclaredType): ScalarType {
  return type === "Bool" ? "boolean" : type;
}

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

/** One parameter or result of a function: its type, and for a reference, whether it may be assigned through. */
export interface SignatureType {
  /** The parameter's name, or the function's name for its result. */
  name: string;
  /** The type of the value, or of the value a reference points at. */
  type: Type;
  /** For a reference type, whether it is shared (&) or mutable (&mut). Absent for a value. */
  reference?: "shared" | "mutable";
}

/** A function declared in a block: its parameter and result types. Its name is a callable, not a value. */
export interface FunctionBinding {
  /** Discriminant for function names. */
  kind: "function";
  /** The parameters, in order. */
  params: SignatureType[];
  /** The result type. */
  result: SignatureType;
  /** For a reference result, the index of the parameter that the result refers to. */
  resultParam?: number;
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
 * Reports whether two types are the same: the same scalar, arrays of the same element type and length, or the same struct or enum.
 * @param a The first type.
 * @param b The second type.
 * @returns True if the types are the same.
 */
export function sameType(a: Type, b: Type): boolean {
  if (isArrayType(a)) return isArrayType(b) && a.length === b.length && sameType(a.element, b.element);
  if (isStructType(a)) return isStructType(b) && a.name === b.name;
  if (isFunctionType(a)) return isFunctionType(b) && a.params.length === b.params.length && a.params.every((param, index) => sameType(param, b.params[index] ?? param)) && sameType(a.result, b.result);
  if (isEnumType(a)) return a === b;
  return a === b;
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
