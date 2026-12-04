import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { EnumDeclaration, Expr, FieldDeclaration, FunctionDeclaration, Operand, StructDeclaration } from "../../ast/ast";

/** A reference to another binding, created by `&name` or `&mut name`. */
export interface Reference {
  /** Discriminant for references. */
  kind: "reference";
  /** The binding the reference points at. Reading through it sees later assignments. */
  target: Binding;
  /** Whether the reference may be assigned through with `*name = ...;`. */
  mutable: boolean;
}

/** What one slot of an array holds: a scalar, or a function value when the array's elements are functions. */
export type ArrayElement = Operand | FunctionValue;

/** An array held by a binding: its elements, which all have one type. */
export interface ArrayValue {
  /** Discriminant for arrays. */
  kind: "array";
  /** The elements, in order. Element assignment replaces one of them. */
  elements: ArrayElement[];
}

/** A struct held by a binding: its name, and the value of each field. */
export interface StructValue {
  /** Discriminant for structs. */
  kind: "struct";
  /** The struct's name. */
  name: string;
  /** The field values, keyed by field name. Field assignment replaces one of them. */
  fields: Map<string, Value>;
  /** For a record of a block, the functions that the block declares, keyed by name, which a method call reaches. Absent for a declared struct. */
  functions?: Map<string, FunctionValue>;
  /** For a record returned by a call, the declaration of the function that returned it. A type test with a function name compares it. */
  origin?: FunctionDeclaration;
  /** For a declared struct, its declaration, which identifies the struct type. Absent for a record of a block. */
  declaration?: StructDeclaration;
}

/** A struct declared in a block. Its name is bound to it so that literals can give their fields their declared types. */
export interface Definition {
  /** Discriminant for struct declarations. */
  kind: "definition";
  /** The struct's name. */
  name: string;
  /** The fields as declared, with their types. */
  fields: FieldDeclaration[];
  /** The declaration itself, which identifies the struct type. */
  declaration: StructDeclaration;
  /** The blocks enclosing the declaration, outermost first. A field's type name is resolved in them. */
  scope: Env;
}

/** An enum declared in a block, bound so that a variant can name the declaration it belongs to. */
export interface Enumeration {
  /** Discriminant for enum declarations. */
  kind: "enumeration";
  /** The declaration itself, which identifies the enum type. */
  declaration: EnumDeclaration;
}

/** A function declared in a block, with the blocks it was declared in. Those blocks are shared, so it sees their current values. */
export interface FunctionValue {
  /** Discriminant for function declarations. */
  kind: "function";
  /** The declaration: its parameters, result type and body. */
  declaration: FunctionDeclaration;
  /** The blocks enclosing the declaration, outermost first. */
  captured: Env;
}

/** A module read by a program: the exports it declares, each with its value. */
export interface ModuleValue {
  /** Discriminant for modules. */
  kind: "module";
  /** The exported values, keyed by name. */
  exports: Map<string, Operand>;
}

/** What a binding holds: a scalar, an array, a struct, a reference, a struct declaration, a function or a module. */
export type Value = Operand | ArrayValue | StructValue | Reference | Definition | Enumeration | FunctionValue | ModuleValue;

/** A value bound by a let declaration, at evaluation time. */
export interface Binding {
  /** The current value of the name. */
  value: Value;
}

/** Bindings declared by one block, keyed by name. */
export type Scope = Map<string, Binding>;

/** The blocks being evaluated, outermost first. */
export type Env = Scope[];

/**
 * Reports whether a held value is a reference rather than a scalar.
 * @param value The value to check.
 * @returns True if the value is a reference.
 */
export function isReference(value: Value): value is Reference {
  return typeof value === "object" && "kind" in value && value.kind === "reference";
}

/**
 * Reports whether a held value is an array.
 * @param value The value to check.
 * @returns True if the value is an array.
 */
export function isArray(value: Value): value is ArrayValue {
  return typeof value === "object" && "kind" in value && value.kind === "array";
}

/**
 * Reports whether a held value is a struct.
 * @param value The value to check.
 * @returns True if the value is a struct.
 */
export function isStruct(value: Value): value is StructValue {
  return typeof value === "object" && "kind" in value && value.kind === "struct";
}

/**
 * Reports whether a held value is a struct declaration.
 * @param value The value to check.
 * @returns True if the value is a struct declaration.
 */
export function isDefinition(value: Value): value is Definition {
  return typeof value === "object" && "kind" in value && value.kind === "definition";
}

/**
 * Reports whether a held value is an enum declaration.
 * @param value The value to check.
 * @returns True if the value is an enum declaration.
 */
export function isEnumeration(value: Value): value is Enumeration {
  return typeof value === "object" && "kind" in value && value.kind === "enumeration";
}

/**
 * Reports whether a held value is a function.
 * @param value The value to check.
 * @returns True if the value is a function.
 */
export function isFunction(value: Value): value is FunctionValue {
  return typeof value === "object" && "kind" in value && value.kind === "function";
}

/**
 * Reports whether a held value is a module.
 * @param value The value to check.
 * @returns True if the value is a module.
 */
export function isModule(value: Value): value is ModuleValue {
  return typeof value === "object" && "kind" in value && value.kind === "module";
}

/**
 * Reports whether a held value is a scalar, a number, a boolean or an enum variant, rather than an array, struct, reference, declaration or function.
 * @param value The value to check.
 * @returns True if the value is a scalar.
 */
export function isScalarValue(value: Value): value is Operand {
  return typeof value === "boolean" || !("kind" in value) || value.kind === "variant";
}

/**
 * Finds the binding for a name, searching from the innermost block outward.
 * @param env The enclosing blocks, outermost first.
 * @param name The name to look up.
 * @returns The binding, or undefined if no enclosing block declares the name.
 */
export function lookup(env: Env, name: string): Binding | undefined {
  for (let i = env.length - 1; i >= 0; i--) {
    const binding = env[i]?.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/** Evaluates one expression to a scalar, in the blocks and loop budget of the caller. */
export type Evaluate = (expr: Expr) => Result<Operand, TuffError>;

/** Evaluates one expression to the value it stores: a scalar, an array, a struct or a function, as a declaration would store it. */
export type Stored = (expr: Expr) => Result<Value, TuffError>;

