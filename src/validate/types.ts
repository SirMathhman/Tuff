import { type PrimitiveTuffType } from "../ast.ts";
import { typeMismatchHint, type TuffError } from "../errors.ts";
import type { ErrResult } from "../result.ts";

/**
 * An array type: a homogeneous sequence of one element type.
 *
 * @purpose Carries the element type inferred from an array literal so indexing can yield it.
 */
interface ArrayType {
  kind: "array";
  element: TuffType;
  /** The declared length, present only when the array's type came from a `[Element; Length]` annotation. */
  length?: number;
}

/**
 * A struct type: a named user-defined record.
 *
 * @purpose Carries a struct's name so references, literals, and annotations can be compared by identity; the fields themselves live in the struct table.
 */
interface StructType {
  kind: "struct";
  name: string;
}

/**
 * A scope-snapshot type: the value a bare `this` produces.
 *
 * @purpose Carries the binding table the snapshot was taken from so field access on it resolves against exactly those bindings rather than the surrounding scope; `bindings` is the table's identity, letting two snapshots compare by the scope they captured.
 */
interface ScopeType {
  kind: "scope";
  bindings: BindingTable;
}

/**
 * A global-scope-snapshot type: the value a bare `global.this` produces.
 *
 * @purpose Carries the frozen root binding table the snapshot was taken from so field access on it resolves against exactly the top-level bindings, excluding inner scopes.
 */
interface GlobalScopeType {
  kind: "global_scope";
  bindings: BindingTable;
}

/**
 * A function-scope-snapshot type: the value a `NAME.this` expression produces.
 *
 * @purpose Marks the open-ended snapshot of a named function's running frame (its parameters plus any locals declared so far); body locals are unknown statically, so field reads through it are accepted and resolved at runtime.
 */
interface FnScopeType {
  kind: "fn_scope";
  /** The named function whose frame the snapshot captures. */
  fnName: string;
}

/**
 * An object type: a named singleton with shared mutable state.
 *
 * @purpose Carries the object's name so references, member access, and return annotations compare by identity; the members themselves live in the object table.
 */
interface ObjectType {
  kind: "object";
  name: string;
}

/**
 * The value types Tuff distinguishes.
 *
 * @purpose Lets validation infer each expression's type statically so type rules are checked before evaluation.
 */
export type TuffType =
  | PrimitiveTuffType
  | ArrayType
  | StructType
  | ScopeType
  | GlobalScopeType
  | FnScopeType
  | ObjectType;

/**
 * Reports whether a type is an array type.
 *
 * @param type - The type to check.
 * @returns True when `type` is an {@link ArrayType}.
 * @purpose Narrows a {@link TuffType} to its array form without repeating the shape test.
 */
export function isArrayType(type: TuffType): type is ArrayType {
  return typeof type === "object" && type.kind === "array";
}

/**
 * Reports whether a type is a struct type.
 *
 * @param type - The type to check.
 * @returns True when `type` is a {@link StructType}.
 * @purpose Narrows a {@link TuffType} to its struct form without repeating the shape test.
 */
export function isStructType(type: TuffType): type is StructType {
  return typeof type === "object" && type.kind === "struct";
}

/**
 * Reports whether a type is a scope-snapshot type.
 *
 * @param type - The type to check.
 * @returns True when `type` is a {@link ScopeType}.
 * @purpose Narrows a {@link TuffType} to its scope form without repeating the shape test.
 */
export function isScopeType(type: TuffType): type is ScopeType {
  return typeof type === "object" && type.kind === "scope";
}

/**
 * Reports whether a type is a global-scope-snapshot type.
 *
 * @param type - The type to check.
 * @returns True when `type` is a {@link GlobalScopeType}.
 * @purpose Narrows a {@link TuffType} to its global-scope form without repeating the shape test.
 */
export function isGlobalScopeType(type: TuffType): type is GlobalScopeType {
  return typeof type === "object" && type.kind === "global_scope";
}

/**
 * Reports whether a type is a function-scope-snapshot type.
 *
 * @param type - The type to check.
 * @returns True when `type` is an {@link FnScopeType}.
 * @purpose Narrows a {@link TuffType} to its function-scope form without repeating the shape test.
 */
export function isFnScopeType(type: TuffType): type is FnScopeType {
  return typeof type === "object" && type.kind === "fn_scope";
}

/**
 * Reports whether a type is an object type.
 *
 * @param type - The type to check.
 * @returns True when `type` is an {@link ObjectType}.
 * @purpose Narrows a {@link TuffType} to its object form without repeating the shape test.
 */
export function isObjectType(type: TuffType): type is ObjectType {
  return typeof type === "object" && type.kind === "object";
}

/**
 * Reports whether a type is any integer type: plain `int` or a fixed-width width.
 *
 * @param type - The type to check.
 * @returns True when `type` names an integer value type.
 * @purpose Lets arithmetic, ordering comparisons, and indexing accept every integer width, not just plain `int`.
 */
export function isIntType(type: TuffType): type is PrimitiveTuffType {
  return typeof type === "string" && type !== "bool";
}

/**
 * Reports whether two scope-snapshot types capture the same bindings.
 *
 * @param left - One scope type to compare.
 * @param right - The other scope type to compare.
 * @returns True when both snapshots captured the same set of names, each with an identical type.
 * @purpose Compares snapshots by their frozen contents rather than table identity, so a snapshot taken from a live table still matches the table it was taken from even after the table grows.
 */
export function scopeTypesEqual(left: TuffType, right: TuffType): boolean {
  if (!isScopeType(left) || !isScopeType(right)) {
    return false;
  }
  if (left.bindings.size !== right.bindings.size) {
    return false;
  }
  for (const [name, info] of left.bindings) {
    const other = right.bindings.get(name);
    if (other === undefined || !typesEqual(info.type, other.type)) {
      return false;
    }
  }
  return true;
}

/**
 * Reports whether one scope snapshot captured at least the bindings of another.
 *
 * @param base - The scope type whose bindings must all be present.
 * @param candidate - The scope type being checked to contain them.
 * @returns True when every binding in `base` appears in `candidate` with an identical type.
 * @purpose Lets a self-typed function's return check accept the body's snapshot, which captures the parameters plus any locals the body declares.
 */
export function scopeContains(base: TuffType, candidate: TuffType): boolean {
  if (!isScopeType(base) || !isScopeType(candidate)) {
    return false;
  }
  for (const [name, info] of base.bindings) {
    const other = candidate.bindings.get(name);
    if (other === undefined || !typesEqual(info.type, other.type)) {
      return false;
    }
  }
  return true;
}

/**
 * Renders a type for diagnostics.
 *
 * @param type - The type to render.
 * @returns A source-facing name: `int`, `bool`, a width such as `u8`, or `array<T>` for an array.
 * @purpose Gives error messages a readable name for every type, including nested arrays.
 */
export function formatType(type: TuffType): string {
  if (isArrayType(type)) {
    return type.length !== undefined
      ? `array<${formatType(type.element)}, ${type.length}>`
      : `array<${formatType(type.element)}>`;
  }
  if (isStructType(type)) {
    return type.name;
  }
  if (isScopeType(type)) {
    return "scope";
  }
  if (isGlobalScopeType(type)) {
    return "global scope";
  }
  if (isFnScopeType(type)) {
    return `${type.fnName}'s scope`;
  }
  if (isObjectType(type)) {
    return type.name;
  }
  return type;
}

/**
 * Reports whether two types are identical.
 *
 * @param left - One type to compare.
 * @param right - The other type to compare.
 * @returns True when both types name the same value type, recursing into array element types and comparing declared array lengths exactly.
 * @purpose Answers "are these two types the same?" for every site that needs identity — branch agreement, assignment targets, comparison operands, and array-element homogeneity.
 */
export function typesEqual(left: TuffType, right: TuffType): boolean {
  if (isArrayType(left) && isArrayType(right)) {
    return (
      left.length === right.length && typesEqual(left.element, right.element)
    );
  }
  // Structs compare by name: two structs with identical fields but different
  // names are distinct types.
  if (isStructType(left) && isStructType(right)) {
    return left.name === right.name;
  }
  // Two snapshots agree when they captured the same bindings, so a field read
  // through one sees exactly the names that were visible there. A current-scope
  // snapshot and a global snapshot never agree: they capture different scopes
  // even when the frozen contents happen to match.
  if (isScopeType(left) && isScopeType(right)) {
    return scopeTypesEqual(left, right);
  }
  if (isGlobalScopeType(left) && isGlobalScopeType(right)) {
    return scopeTypesEqual(
      { kind: "scope", bindings: left.bindings },
      { kind: "scope", bindings: right.bindings },
    );
  }
  // Two function-scope snapshots agree when they name the same function;
  // their contents are live frames, unknown statically.
  if (isFnScopeType(left) && isFnScopeType(right)) {
    return left.fnName === right.fnName;
  }
  // Objects compare by name, like structs: two singletons with identical
  // members but different names are distinct types.
  if (isObjectType(left) && isObjectType(right)) {
    return left.name === right.name;
  }
  return left === right;
}

/**
 * A variable's static properties during validation.
 *
 * @purpose Carries a variable's inferred type and whether it may be reassigned so references and assignment targets can be checked without executing anything.
 */
interface BindingInfo {
  type: TuffType;
  mutable: boolean;
}

/**
 * The binding table during validation.
 *
 * @purpose Maps variable names to their static properties so name resolution and type checking share one pass.
 */
export type BindingTable = Map<string, BindingInfo>;

/**
 * A function's signature as seen by calls.
 *
 * @purpose Carries each parameter's type and the declared return type so call sites can be checked argument-by-argument without evaluating the body.
 */
export interface FunctionSignature {
  params: TuffType[];
  returnType: TuffType;
}

/**
 * The function table during validation.
 *
 * @purpose Maps function names to their signatures; collected in a pre-pass over every statement so recursion and forward calls resolve regardless of definition order.
 */
export type FunctionTable = Map<string, FunctionSignature>;

/**
 * A struct's fields as seen by literals and annotations.
 *
 * @purpose Carries each field's type so a literal can be checked field-by-field and a field access can yield its type.
 */
interface StructSignature {
  fields: Map<string, TuffType>;
  /** Field names declared `mut` in the definition; only these may be written. */
  mutableFields: Set<string>;
}

/**
 * The struct table during validation.
 *
 * @purpose Maps struct names to their fields; collected in a pre-pass over every statement so a body may use a struct defined later in the same body.
 */
export type StructTable = Map<string, StructSignature>;

/**
 * A namespace member as seen by qualified references.
 *
 * @purpose Carries the member's type plus, for a function member, its parameter types so a qualified call can check its arguments; `params` is absent for constants.
 */
interface NamespaceMember {
  type: TuffType;
  params?: TuffType[];
}

/**
 * The namespace table during validation.
 *
 * @purpose Maps a qualified member name (`Foo::get`, `A::B::x`) to the member's type so a qualified reference can yield its type and a qualified call can check its arguments.
 */
export type NamespaceTable = Map<string, NamespaceMember>;

/**
 * An object's members as seen by member access and return annotations.
 *
 * @purpose Carries each field's type plus, for a method member, its parameter types so `Name::member` can yield its type and a chained call can check its arguments.
 */
export interface ObjectMember {
  type: TuffType;
  /** The method's parameter types; absent for a field member. */
  params?: TuffType[];
}

/**
 * The object table during validation.
 *
 * @purpose Maps an object's name to its members, keyed by member name (`MySingleton::counter`), so member access and self-return annotations resolve against the declared shape.
 */
export type ObjectTable = Map<string, Map<string, ObjectMember>>;

/**
 * The shared state threaded through validation, mirroring the evaluator's `Env`.
 *
 * @purpose Bundles the tables every rule needs into one context object so adding shared state is a single-signature change rather than touching every call site; `bindings` is the current scope while `globalBindings` is the root table that `global.this` resolves against.
 */
export interface ValidateContext {
  bindings: BindingTable;
  globalBindings: BindingTable;
  functions: FunctionTable;
  structs: StructTable;
  namespaces: NamespaceTable;
  objects: ObjectTable;
  /** The object whose body is being validated, so `Name::this` and self-return annotations resolve only inside that object's own methods. */
  currentObject?: string;
  /** True while validating a method's direct body (not a function nested inside it), so a bare `this` there names the object rather than snapshotting the scope. */
  inObjectMethodBody?: boolean;
}

/**
 * Builds a validate diagnostic for a struct-related rule.
 *
 * @purpose Keeps the struct literal, field access, and annotation checks' error shapes identical.
 */
export function structError(
  message: string,
  position: number,
  hint: string,
): ErrResult<TuffError> {
  return { ok: false, error: { kind: "validate", message, position, hint } };
}

/**
 * Builds a type-mismatch diagnostic for a value used where another type is required.
 *
 * @param actual - The type of the offending value.
 * @param expected - The type the context requires.
 * @param position - The source position of the offending expression.
 * @param context - An optional construct name to include in the hint.
 * @purpose Centralizes the type-rule wording so validation and evaluation read identically.
 */
export function typeMismatch(
  actual: TuffType,
  expected: TuffType,
  position: number,
  context?: string,
): ErrResult<TuffError> {
  const message = `type mismatch: got ${formatType(actual)}, expected ${formatType(expected)}`;
  return { ok: false, error: { kind: "validate", message, position, hint: typeMismatchHint(formatType(expected), context) } };
}
