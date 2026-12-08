import {
  FLOAT_TYPE_NAMES,
  INTEGER_RANGES,
  isBaseTypeName,
  isIntegerTypeName,
  SCALAR_FOR_NAME,
  WIDTH_NAMES,
  type BaseTypeName,
  type FloatTypeName,
  type IntegerTypeName,
  type ScalarTag,
} from "../../type-names.ts";
import type {
  ArrayShape,
  DeclarationAnnotation,
  Refinement,
  TypeAliasDeclNode,
  TypePointerLevel,
} from "../../parser/ast.ts";

/** A narrow integer scalar kind, derived from the shared width names. */
export type NarrowKind = Lowercase<IntegerTypeName>;

/** Every scalar kind tag the type system uses. */
export type ScalarKind = ScalarTag | "unit" | "infer";

/** A type with no reference component. */
export interface ScalarType {
  /** The discriminant tag; 'unit' is the type of constructs with no value. */
  kind: ScalarKind;
  /** The conditions every value stored in a place of this integer type meets, all of which hold. */
  refinements?: readonly Refinement[] | undefined;
}

/** The type of a reference. */
export interface RefType {
  /** The discriminant tag. */
  kind: "ref";
  /** Whether the reference is '&mut'. */
  mutable: boolean;
  /** The referenced type. */
  inner: Type;
}

/** The type of a fixed-size array: scalar elements, or string handles. */
export interface ArrayType {
  /** The discriminant tag. */
  kind: "array";
  /** The shared element type: a scalar, or a string handle for '*Str' elements. */
  element: Type;
  /** The number of elements; always positive. */
  length: number;
}

/** The type of a slice: a borrow of an array's storage, with a shared element type. */
export interface SliceType {
  /** The discriminant tag. */
  kind: "slice";
  /** Whether the slice is '*mut', writable through an index. */
  mutable: boolean;
  /** The shared element type: a scalar, or a string handle for '*Str' elements. */
  element: Type;
}

/** The type of a declared struct value. */
export interface StructType {
  /** The discriminant tag. */
  kind: "struct";
  /** The struct's declared name. */
  name: string;
  /** The instantiated type arguments, in the struct's parameter order, when
   * the value was built from a generic struct; undefined otherwise. A field
   * read substitutes them into the field's declared type. */
  typeArgs?: Type[];
}

/** A type parameter of the function being checked: a symbolic scalar that
 * only call sites resolve, by substituting the type arguments they name. */
export interface ParamType {
  /** The discriminant tag. */
  kind: "param";
  /** The parameter's name as written in the function's '<...>' list. */
  name: string;
}

/** The type of a tuple value with heterogeneous element types. */
export interface TupleType {
  /** The discriminant tag. */
  kind: "tuple";
  /** The element types, in written order; always at least two. */
  elements: Type[];
}

/** The type of a function value: a parameter list and a result type. */
export interface FnType {
  /** The discriminant tag. */
  kind: "fn";
  /** The parameter types, in written order; empty for a zero-parameter function. */
  params: Type[];
  /** The result type. */
  ret: Type;
}

/** A Tuff static type. */
export type Type =
  ScalarType | RefType | ArrayType | SliceType | StructType | TupleType | FnType | ParamType;

/**
 * Builds the static type of a function value from its parameter and result types.
 * @param params - The parameter types, in written order.
 * @param ret - The result type.
 * @returns The function type.
 */
export function fnType(params: readonly Type[], ret: Type): FnType {
  return { kind: "fn", params: [...params], ret };
}

/** The boolean type. */
export const BOOL: ScalarType = { kind: "bool" };

/**
 * The character type: a standalone scalar holding one character's code point.
 * Every code point fits the U32 range, which is why the runtime stores it as
 * a plain number; Char does not interoperate with U32 values.
 */
export const CHAR: ScalarType = { kind: "char" };

/**
 * The string type: the pointee of a string handle. A string value itself is
 * never written as a bare annotation type; a string literal denotes a value
 * of type {@link STRING_HANDLE}, an immutable reference to a Str.
 */
export const STR: ScalarType = { kind: "str" };

/** The static type of a string literal: an immutable reference to a Str. */
export const STRING_HANDLE: Type = { kind: "ref", mutable: false, inner: STR };

/** The type of constructs with no value. */
export const UNIT: ScalarType = { kind: "unit" };

/**
 * The placeholder standing for a return type still being inferred. It exists
 * only inside an inference pass and must never reach a checked program.
 */
export const INFERRED: ScalarType = { kind: "infer" };

/**
 * The scalar type of each suffixed integer width. The keys are checked
 * against IntegerTypeName and the kind tags come from the shared table.
 */
export const INTEGER_TYPES: Record<IntegerTypeName, ScalarType> = {
  I8: { kind: SCALAR_FOR_NAME.I8 },
  U8: { kind: SCALAR_FOR_NAME.U8 },
  I16: { kind: SCALAR_FOR_NAME.I16 },
  U16: { kind: SCALAR_FOR_NAME.U16 },
  I32: { kind: SCALAR_FOR_NAME.I32 },
  U32: { kind: SCALAR_FOR_NAME.U32 },
  I64: { kind: SCALAR_FOR_NAME.I64 },
  U64: { kind: SCALAR_FOR_NAME.U64 },
  ISize: { kind: SCALAR_FOR_NAME.ISize },
  USize: { kind: SCALAR_FOR_NAME.USize },
};

/**
 * The scalar type of each float width. The keys are checked against
 * FloatTypeName and the kind tags come from the shared table. Floats carry no
 * range: F32 and F64 are distinct only to the static type system, both being
 * plain runtime numbers.
 */
export const FLOAT_TYPES: Record<FloatTypeName, ScalarType> = {
  F32: { kind: SCALAR_FOR_NAME.F32 },
  F64: { kind: SCALAR_FOR_NAME.F64 },
};

/** The type a number takes when nothing demands a width. */
export const DEFAULT_INTEGER: ScalarType = INTEGER_TYPES.I32;

/** The type a float-form number takes when nothing demands a width. */
export const DEFAULT_FLOAT: ScalarType = FLOAT_TYPES.F64;

/** The language-facing names of the numeric widths, keyed by lowercase kind. */
const NAME_FOR_KIND: Readonly<Record<string, string | undefined>> = Object.fromEntries(
  [...WIDTH_NAMES, ...FLOAT_TYPE_NAMES].map((name) => [name.toLowerCase(), name]),
);

/** The scalar kinds that hold a number: the integer widths and the floats. 'Int' is only the integer widths' supertype. */
const NUMERIC_KINDS: readonly ScalarKind[] = [
  ...WIDTH_NAMES.map((name) => SCALAR_FOR_NAME[name]),
  SCALAR_FOR_NAME.F32,
  SCALAR_FOR_NAME.F64,
];

/**
 * Looks up the scalar kind an 'is' type name tests against.
 * @param name - The base type name written after 'is'.
 * @returns The scalar kind the name denotes.
 */
export function scalarForName(name: BaseTypeName): ScalarKind {
  return SCALAR_FOR_NAME[name];
}

/**
 * Builds the static type an annotation names: the base name's scalar (or an
 * array of it when a length is written), wrapped in one reference layer per
 * pointer level, outermost first as written. A '*Str' array element denotes
 * the string handle type, not the bare scalar; a type parameter's name stands
 * as the symbolic kind, resolved only at call sites.
 * @param pointers - The pointer levels written before the base name.
 * @param name - The base type name, or a type parameter's name.
 * @param array - The declared array shape when the annotation writes '[name; length]'.
 * @param refinements - The conditions written on the base name, if any.
 * @returns The type the annotation declares.
 */
export function typeForAnnotation(
  pointers: readonly TypePointerLevel[],
  name: string,
  array?: ArrayShape,
  refinements?: readonly Refinement[],
): Type {
  // Conditions never stand on a type parameter: the checks reject them before
  // resolution ever sees one.
  const scalar: Type = isBaseTypeName(name)
    ? conditioned({ kind: scalarForName(name) }, refinements)
    : { kind: "param", name };
  let type: Type =
    array === undefined
      ? scalar
      : {
          kind: "array",
          element: array.handle === true ? STRING_HANDLE : scalar,
          length: array.length,
        };
  for (let i = pointers.length - 1; i >= 0; i--) {
    type = { kind: "ref", mutable: pointers[i]!.mutable, inner: type };
  }
  return type;
}

/**
 * Builds the static type a slice annotation demands: the element's resolved
 * type as the slice's element, with the innermost pointer level setting the
 * slice's mutability and every outer pointer level wrapping the slice in a
 * reference. At least one pointer level is required, since a slice annotation
 * always writes '*'.
 * @param pointers - The pointer levels written before the slice, outermost first.
 * @param element - The element annotation's resolved type.
 * @returns The type the slice annotation declares.
 */
export function sliceType(pointers: readonly TypePointerLevel[], element: Type): Type {
  const innermost = pointers[pointers.length - 1]!;
  let type: Type = { kind: "slice", mutable: innermost.mutable, element };
  for (let i = pointers.length - 2; i >= 0; i--) {
    type = { kind: "ref", mutable: pointers[i]!.mutable, inner: type };
  }
  return type;
}

/**
 * Tests whether a type is any numeric scalar, at any width.
 * @param type - The type to test.
 * @returns True for every integer width and every float width.
 */
export function isNumeric(type: Type): boolean {
  if (type.kind === "ref" || type.kind === "array" || type.kind === "slice") return false;
  if (
    type.kind === "struct" ||
    type.kind === "tuple" ||
    type.kind === "fn" ||
    type.kind === "param"
  )
    return false;
  return NUMERIC_KINDS.includes(type.kind);
}

/**
 * Tests whether a type is one of the suffixed integer widths.
 * @param type - The type to test.
 * @returns True for 'I8' through 'USize', but not for 'Int', the floats, 'bool', or references.
 */
export function isNarrowInteger(type: Type): boolean {
  if (type.kind === "ref" || type.kind === "array" || type.kind === "slice") return false;
  if (type.kind === "struct" || type.kind === "tuple" || type.kind === "fn") return false;
  const name = NAME_FOR_KIND[type.kind];
  return name !== undefined && isIntegerTypeName(name);
}

/**
 * Tests whether a type is one of the float widths.
 * @param type - The type to test.
 * @returns True for 'F32' or 'F64', but not for an integer width or 'Int'.
 */
export function isFloatScalar(type: Type): boolean {
  return type.kind === "f32" || type.kind === "f64";
}

/**
 * Tests whether a type is a function's unresolved type parameter.
 * @param type - The type to test.
 * @returns True for the symbolic 'param' kind.
 */
export function isTypeParam(type: Type): boolean {
  return type.kind === "param";
}

/**
 * Tests whether a type is a string handle: a reference pointing at a Str.
 * @param type - The type to test.
 * @returns True when the type references a string value.
 */
export function isStringHandle(type: Type): boolean {
  return type.kind === "ref" && type.inner.kind === "str";
}

/**
 * Returns a narrow integer type's inclusive value bounds.
 * @param type - The type to query.
 * @returns The width's [min, max], or undefined for any other type.
 */
export function narrowRange(type: Type): readonly [number, number] | undefined {
  const name = NAME_FOR_KIND[type.kind];
  return name !== undefined && isIntegerTypeName(name) ? INTEGER_RANGES[name] : undefined;
}

/**
 * Renders a type for diagnostics.
 * @param type - The type to render.
 * @returns A readable name such as '&mut number', '[I32; 3]', '(U8, Int)', or '&mut U8'.
 */
export function typeName(type: Type): string {
  if (type.kind === "ref") return `&${type.mutable ? "mut " : ""}${typeName(type.inner)}`;
  if (type.kind === "array") return `[${typeName(type.element)}; ${type.length}]`;
  if (type.kind === "slice") return `${type.mutable ? "*mut [" : "*["}${typeName(type.element)}]`;
  if (type.kind === "tuple") return `(${type.elements.map(typeName).join(", ")})`;
  if (type.kind === "fn")
    return `(${type.params.map(typeName).join(", ")}) => ${typeName(type.ret)}`;
  if (type.kind === "struct") {
    return type.typeArgs === undefined
      ? type.name
      : `${type.name}<${type.typeArgs.map(typeName).join(", ")}>`;
  }
  if (type.kind === "param") return type.name;
  if (type.kind === "unit") return "no value";
  if (type.kind === "infer") return "an inferred type";
  if (type.kind === "char") return "Char";
  if (type.kind === "str") return "Str";
  const narrow = NAME_FOR_KIND[type.kind] ?? type.kind;
  const conditions = conditionsOf(type);
  if (conditions.length === 0) return narrow;
  // Every condition is written against the same width, so '&' joins them.
  const written = conditions.map((c) => `${c.operator} ${c.value}`);
  return `${narrow} ${written.join(` & ${narrow} `)}`;
}

/**
 * Tests whether a type is the inference placeholder, at any reference depth.
 * @param type - The type to test.
 * @returns True when the placeholder occurs anywhere inside it.
 */
export function hasInferred(type: Type): boolean {
  if (type.kind === "infer") return true;
  if (type.kind === "ref") return hasInferred(type.inner);
  if (type.kind === "tuple") return type.elements.some(hasInferred);
  if (type.kind === "fn") return type.params.some(hasInferred) || hasInferred(type.ret);
  if (type.kind === "array" || type.kind === "slice") return hasInferred(type.element);
  return false;
}

/**
 * Decides whether two operand types may be compared with each other: equality
 * needs one shared type (references comparing their pointees, slices their
 * element types), while ordering needs one shared numeric or character type.
 * @param a - The left operand's type.
 * @param b - The right operand's type.
 * @param equality - Whether the operator is '==' or '!='.
 * @returns True when the pair may be compared.
 */
export function isComparablePair(a: Type, b: Type, equality: boolean): boolean {
  return equality
    ? a.kind !== "unit" &&
        (a.kind === "ref" && b.kind === "ref"
          ? sameType(a.inner, b.inner)
          : a.kind === "slice" && b.kind === "slice"
            ? sameType(a.element, b.element)
            : sameType(a, b))
    : (isNumeric(a) || a.kind === "char") && (isNumeric(b) || b.kind === "char") && sameType(a, b);
}

/**
 * Compares two types purely structurally, by kind and content rather than by
 * rendered name, so a struct whose name renders like a scalar never compares
 * equal to it. Permissiveness for the inference placeholder is never encoded
 * here; callers inside an inference context consult the placeholder
 * explicitly and defer instead of failing.
 * @param a - The first type.
 * @param b - The second type.
 * @returns True if the types are identical.
 */
export function sameType(a: Type, b: Type): boolean {
  if (a.kind !== b.kind) return false;
  // The kinds already match, so each arm re-tests b's kind to narrow it.
  switch (a.kind) {
    case "ref":
      return b.kind === "ref" && a.mutable === b.mutable && samePart(a.inner, b.inner);
    case "array":
      return b.kind === "array" && a.length === b.length && samePart(a.element, b.element);
    case "slice":
      return b.kind === "slice" && a.mutable === b.mutable && samePart(a.element, b.element);
    case "struct":
      return b.kind === "struct" && a.name === b.name && sameTypeArgs(a.typeArgs, b.typeArgs);
    case "param":
      return b.kind === "param" && a.name === b.name;
    case "tuple":
      return b.kind === "tuple" && sameTuple(a, b);
    case "fn":
      return b.kind === "fn" && sameFn(a, b);
    default:
      return true;
  }
}

/**
 * Compares two function value types: every parameter and the result, in order.
 * @param a - The first function type.
 * @param b - The second function type.
 * @returns True when both hold the same parameter and result types.
 */
function sameFn(a: FnType, b: FnType): boolean {
  return (
    a.params.length === b.params.length &&
    a.params.every((param, i) => samePart(param, b.params[i]!)) &&
    samePart(a.ret, b.ret)
  );
}

/**
 * Compares two struct instantiations' type arguments: both absent, or equal
 * one by one in order.
 * @param a - The first instantiation's arguments, undefined for a plain struct.
 * @param b - The second instantiation's arguments, undefined for a plain struct.
 * @returns True when both instantiations hold the same argument types.
 */
function sameTypeArgs(a: readonly Type[] | undefined, b: readonly Type[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((t, i) => sameType(t, b[i]!));
}

/**
 * Compares two tuple types element by element, in written order.
 * @param a - The first tuple type.
 * @param b - The second tuple type.
 * @returns True when both hold the same element types in the same order.
 */
function sameTuple(a: TupleType, b: TupleType): boolean {
  return (
    a.elements.length === b.elements.length &&
    a.elements.every((element, i) => samePart(element, b.elements[i]!))
  );
}

/**
 * Narrows a type to an integer width, the only kind that carries a condition.
 * @param type - The type.
 * @returns True for an integer width.
 */
function isIntegerScalar(type: Type): type is ScalarType {
  return narrowRange(type) !== undefined;
}

/**
 * Reads the conditions a type carries.
 * @param type - The type.
 * @returns The conditions every value of the type meets; empty when unconditioned.
 */
export function conditionsOf(type: Type): readonly Refinement[] {
  return "refinements" in type && type.refinements ? type.refinements : [];
}

/**
 * Puts written conditions on a declared place's type. A condition on a type
 * that is not an integer is left off, for the caller to reject. The list is
 * kept in one order without repeats, so the same conditions always compare equal
 * whatever order they were joined in.
 * @param type - The declared type.
 * @param refinements - The written conditions, if any.
 * @returns The place's type.
 */
export function conditioned(type: Type, refinements: readonly Refinement[] | undefined): Type {
  if (!refinements?.length || !isIntegerScalar(type)) return type;
  return { ...type, refinements: canonicalConditions(refinements) };
}

/**
 * Sorts conditions by their text and drops exact repeats.
 * @param refinements - The conditions, in any order.
 * @returns The conditions in canonical order, each once.
 */
function canonicalConditions(refinements: readonly Refinement[]): Refinement[] {
  const byText = new Map<string, Refinement>();
  for (const refinement of refinements) {
    const text = `${refinement.operator} ${refinement.value}`;
    if (!byText.has(text)) byText.set(text, refinement);
  }
  const texts = [...byText.keys()].sort();
  return texts.map((text) => byText.get(text)!);
}

/**
 * Drops a place's condition: a value read from it, or an operand of an update,
 * is not itself a conditioned place.
 * @param type - The type.
 * @returns The type without its condition.
 */
export function bare(type: Type): Type {
  return isIntegerScalar(type) && type.refinements ? { kind: type.kind } : type;
}

/**
 * Tests whether two types nested inside others agree. A condition there must
 * match exactly: nothing re-proves it when a value is read or written through
 * the enclosing type. At the top level each value is proven instead.
 * @param a - One nested type.
 * @param b - The other.
 * @returns True when the types and their conditions are the same.
 */
function samePart(a: Type, b: Type): boolean {
  const first = conditionsOf(a);
  const second = conditionsOf(b);
  const agree =
    first.length === second.length &&
    first.every((c, i) => c.operator === second[i]!.operator && c.value === second[i]!.value);
  return agree && sameType(a, b);
}

/**
 * Tests whether a value may be used where a type with fewer conditions is
 * expected. Only a value that cannot be written back through may forget a
 * condition: an immutable reference or slice, or a copied array or tuple.
 * @param from - The value's type.
 * @param to - The expected type.
 * @returns True when the two differ only by conditions that may be forgotten.
 */
export function widens(from: Type, to: Type): boolean {
  const part = (a: Type, b: Type): boolean =>
    samePart(a, b) || (conditionsOf(b).length === 0 && (sameType(a, b) || widens(a, b)));
  if (from.kind === "ref" && to.kind === "ref") {
    return !from.mutable && !to.mutable && part(from.inner, to.inner);
  }
  if (from.kind === "slice" && to.kind === "slice") {
    return !from.mutable && !to.mutable && part(from.element, to.element);
  }
  if (from.kind === "array" && to.kind === "array") {
    return from.length === to.length && part(from.element, to.element);
  }
  if (from.kind !== "tuple" || to.kind !== "tuple") return false;
  const { elements } = to;
  return (
    from.elements.length === elements.length && from.elements.every((e, i) => part(e, elements[i]!))
  );
}

/**
 * Drops every condition a copy or read-only view could forget.
 * @param type - The type.
 * @returns The type without conditions, outside mutable views and functions.
 */
function forgotten(type: Type): Type {
  if (type.kind === "ref") {
    return type.mutable ? type : { ...type, inner: forgotten(type.inner) };
  }
  if (type.kind === "slice") {
    return type.mutable ? type : { ...type, element: forgotten(type.element) };
  }
  if (type.kind === "array") return { ...type, element: forgotten(type.element) };
  if (type.kind === "tuple") return { ...type, elements: type.elements.map(forgotten) };
  return bare(type);
}

/**
 * Finds the one type two alternative results share, forgetting the conditions
 * they disagree on where that is safe.
 * @param a - One result's type.
 * @param b - The other's.
 * @returns The shared type, or undefined when the two do not agree.
 */
export function joined(a: Type, b: Type): Type | undefined {
  if (sameType(a, b)) return a;
  if (widens(a, b)) return b;
  if (widens(b, a)) return a;
  const common = forgotten(a);
  return widens(a, common) && widens(b, common) ? common : undefined;
}

/**
 * Replaces one name by its argument when the name is a type parameter.
 * @param name - The name to replace.
 * @param params - The alias's declared type-parameter names, in order.
 * @param args - The written type-argument names, one per parameter.
 * @returns The argument the name stands for, or the name itself.
 */
function substituteName(name: string, params: readonly string[], args: readonly string[]): string {
  const index = params.indexOf(name);
  return index === -1 ? name : args[index]!;
}

/**
 * Substitutes the written type arguments into a generic alias's target
 * annotation: every parameter name — in a name position or inside a nested
 * instantiation's arguments — becomes the argument written at that parameter's
 * position. The substitution is by name and happens before resolution, so an
 * argument naming an enclosing function's type parameter resolves there, not
 * against the alias's own parameters.
 * @param annotation - The alias's target annotation.
 * @param params - The alias's declared type-parameter names, in order.
 * @param args - The written type-argument names, one per parameter.
 * @returns The target with every parameter name replaced by its argument.
 */
function substituteAnnotationNames(
  annotation: DeclarationAnnotation,
  params: readonly string[],
  args: readonly string[],
): DeclarationAnnotation {
  const current: DeclarationAnnotation = {
    ...annotation,
    name: substituteName(annotation.name, params, args),
    ...(annotation.typeArgs === undefined
      ? {}
      : { typeArgs: annotation.typeArgs.map((arg) => substituteName(arg, params, args)) }),
  };
  if (current.slice !== undefined) {
    current.slice = substituteAnnotationNames(current.slice, params, args);
  } else if (current.tuple !== undefined) {
    current.tuple = current.tuple.map((element) =>
      substituteAnnotationNames(element, params, args),
    );
  } else if (current.fn !== undefined) {
    current.fn = {
      params: current.fn.params.map((param) => substituteAnnotationNames(param, params, args)),
      ret: substituteAnnotationNames(current.fn.ret, params, args),
    };
  }
  return current;
}

/**
 * Expands one annotation through the alias chain: every alias name is replaced
 * by the annotation it names, at any nesting depth, and the conditions written
 * at each hop are all kept, since each of them holds on the expanded type. A
 * generic alias expands only where every parameter is named: the written
 * arguments substitute into its target by name, and a bare or short use stands
 * as written for the resolver to reject. The caller guarantees the registry is
 * acyclic — collection rejects recursive aliases before any expansion runs — so
 * following a chain always ends. An annotation that names no alias and nests
 * none comes back unchanged.
 * @param aliases - The collected alias registry, keyed by name.
 * @param annotation - The written annotation to expand.
 * @returns The annotation the chain lands on, with every hop's conditions.
 */
export function expandAliasAnnotation(
  aliases: ReadonlyMap<string, TypeAliasDeclNode>,
  annotation: DeclarationAnnotation,
): DeclarationAnnotation {
  let current = annotation;
  let conditions = annotation.refinements;
  while (current.name !== "" && aliases.has(current.name)) {
    const decl = aliases.get(current.name)!;
    const ownParams = decl.typeParams ?? [];
    let target: DeclarationAnnotation;
    if (ownParams.length > 0) {
      const written = current.typeArgs;
      if (written === undefined || written.length !== ownParams.length) break;
      target = substituteAnnotationNames(decl.annotation, ownParams, written);
    } else {
      // Type arguments on a plain alias stand as written for the resolver to
      // reject: expanding would drop them and compile the use silently.
      if (current.typeArgs !== undefined) break;
      target = decl.annotation;
    }
    conditions = joinConditions(conditions, target.refinements);
    current = target;
  }
  let expanded = current;
  if (current.slice !== undefined) {
    expanded = { ...current, slice: expandAliasAnnotation(aliases, current.slice) };
  } else if (current.tuple !== undefined) {
    expanded = {
      ...current,
      tuple: current.tuple.map((element) => expandAliasAnnotation(aliases, element)),
    };
  } else if (current.fn !== undefined) {
    expanded = {
      ...current,
      fn: {
        params: current.fn.params.map((param) => expandAliasAnnotation(aliases, param)),
        ret: expandAliasAnnotation(aliases, current.fn.ret),
      },
    };
  }
  if (current === annotation && expanded === current) return annotation;
  return { ...expanded, refinements: conditions };
}

/**
 * Joins two condition lists so every condition written at any hop holds on the
 * expanded type.
 * @param outer - The conditions accumulated so far, if any.
 * @param inner - The next annotation's conditions, if any.
 * @returns Both lists joined, or whichever side exists.
 */
function joinConditions(
  outer: Refinement[] | undefined,
  inner: Refinement[] | undefined,
): Refinement[] | undefined {
  if (outer === undefined) return inner;
  if (inner === undefined) return outer;
  return [...outer, ...inner];
}

/**
 * Substitutes every type parameter inside a type with the type argument its
 * name maps to, at any nesting depth: a call site resolves its generic
 * callee's signature once, and the instantiated types check the arguments and
 * carry the result. Arity checking pairs every parameter of a generic
 * signature with a resolved type argument before substitution runs, so every
 * parameter name the map can meet is in it.
 * @param type - The symbolic type to instantiate.
 * @param substitutions - The resolved type arguments, keyed by parameter name.
 * @returns The instantiated type.
 */
export function substituteType(type: Type, substitutions: ReadonlyMap<string, Type>): Type {
  if (type.kind === "param") return substitutions.get(type.name)!;
  if (type.kind === "ref") return { ...type, inner: substituteType(type.inner, substitutions) };
  if (type.kind === "array")
    return { ...type, element: substituteType(type.element, substitutions) };
  if (type.kind === "slice")
    return { ...type, element: substituteType(type.element, substitutions) };
  if (type.kind === "struct" && type.typeArgs !== undefined)
    return { ...type, typeArgs: type.typeArgs.map((arg) => substituteType(arg, substitutions)) };
  if (type.kind === "tuple")
    return { ...type, elements: type.elements.map((e) => substituteType(e, substitutions)) };
  if (type.kind === "fn")
    return {
      ...type,
      params: type.params.map((p) => substituteType(p, substitutions)),
      ret: substituteType(type.ret, substitutions),
    };
  return type;
}

/**
 * Reads a field's declared type through a struct value's instantiation: the
 * declared type may stand in the struct's type parameters, and the
 * instantiation's arguments substitute them. A plain struct's fields carry no
 * parameters, so the declared type stands as written.
 * @param fieldType - The field's declared type.
 * @param params - The struct's declared type-parameter names, in order.
 * @param args - The instantiation's type arguments, undefined for a plain
 * struct value.
 * @returns The field's type at the instantiation.
 */
export function instantiateField(
  fieldType: Type,
  params: readonly string[],
  args: readonly Type[] | undefined,
): Type {
  if (args === undefined) return fieldType;
  const substitutions = new Map<string, Type>();
  params.forEach((name, index) => substitutions.set(name, args[index]!));
  return substituteType(fieldType, substitutions);
}
