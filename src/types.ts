import { type Annotation, type FunctionDecl, type IntType, INT_RANGES, PLAIN_NUMBER_DEFAULT, type ScalarAnnotation, type StructDecl } from "./ast.ts";

/**
 * A type the static checker knows. Unknown stands for any type the checker cannot decide without running the program, and no check that involves it fails.
 */
export type SType = UnknownType | NumberType | IntegerType | BoolType | StringType | VoidType | ArrayType | RecordType | ReferenceType | FunctionType;

/**
 * A type the checker cannot decide without running the program.
 */
export interface UnknownType {
  /** The discriminant: always "unknown". */
  kind: "unknown";
}

/**
 * A plain number, which is not a sized integer.
 */
export interface NumberType {
  /** The discriminant: always "number". */
  kind: "number";
}

/**
 * A sized integer of one type.
 */
export interface IntegerType {
  /** The discriminant: always "int". */
  kind: "int";
  /** The sized type, such as I32. */
  type: IntType;
}

/**
 * A boolean.
 */
export interface BoolType {
  /** The discriminant: always "bool". */
  kind: "bool";
}

/**
 * A one-character string.
 */
export interface StringType {
  /** The discriminant: always "string". */
  kind: "string";
}

/**
 * The Void value.
 */
export interface VoidType {
  /** The discriminant: always "void". */
  kind: "void";
}

/**
 * An array whose elements have one type. Its length is known only when the checker can see it.
 */
export interface ArrayType {
  /** The discriminant: always "array". */
  kind: "array";
  /** The type of every element. */
  element: SType;
  /** The number of elements, when known. */
  length: number | undefined;
}

/**
 * A record with named fields. A struct record names its struct; an anonymous record has none.
 */
export interface RecordType {
  /** The discriminant: always "record". */
  kind: "record";
  /** The struct the record was built from, when it has one. */
  struct: string | undefined;
  /** The type of each field, keyed by name. */
  fields: Map<string, SType>;
}

/**
 * A borrow of a binding.
 */
export interface ReferenceType {
  /** The discriminant: always "reference". */
  kind: "reference";
  /** The type of the borrowed binding. */
  target: SType;
  /** True for a writable borrow. */
  mutable: boolean;
  /** The nesting depth of the borrowed binding, used to tell whether the reference may be stored in an outer binding. */
  depth: number;
}

/**
 * A function value or declaration: its parameter types and its result type.
 */
export interface FunctionType {
  /** The discriminant: always "function". */
  kind: "function";
  /** The type of each parameter, in order. */
  params: SType[];
  /** The result type, or undefined when the declaration omits its return type. */
  returns: SType | undefined;
}

/** The type the checker cannot decide. */
export const UNKNOWN: UnknownType = { kind: "unknown" };

/**
 * The type a scalar annotation names.
 * @param annotation - A sized integer type or Bool.
 * @returns The corresponding static type.
 */
export function scalarType(annotation: ScalarAnnotation): SType {
  return annotation === "Bool" ? { kind: "bool" } : { kind: "int", type: annotation };
}

/**
 * The field types of a struct declaration.
 * @param decl - The struct declaration.
 * @param structs - The struct declarations of the program.
 * @returns The type of each field, keyed by name.
 */
export function fieldTypes(decl: StructDecl, structs: Map<string, StructDecl>): Map<string, SType> {
  return new Map(decl.fields.map((field) => [field.name, fromAnnotation(field.annotation, structs)] as const));
}

/**
 * The static type an annotation names.
 * @param annotation - The annotation to convert.
 * @param structs - The struct declarations of the program.
 * @returns The static type, or Unknown for a struct name the program does not declare.
 */
export function fromAnnotation(annotation: Annotation, structs: Map<string, StructDecl>): SType {
  if (typeof annotation === "string") {
    return scalarType(annotation);
  }

  if (annotation.kind === "array") {
    return { kind: "array", element: scalarType(annotation.element), length: annotation.length };
  }

  if (annotation.kind === "struct") {
    const decl = structs.get(annotation.name);

    return decl === undefined ? UNKNOWN : { kind: "record", struct: annotation.name, fields: fieldTypes(decl, structs) };
  }

  return { kind: "function", params: annotation.params.map(scalarType), returns: scalarType(annotation.returns) };
}

/**
 * The static type of a function declaration's signature.
 * @param decl - The function declaration.
 * @param structs - The struct declarations of the program.
 * @param inferred - The inferred result type, used when the declaration omits its return type.
 * @returns The parameter and result types.
 */
export function signatureOf(decl: FunctionDecl, structs: Map<string, StructDecl>, inferred?: SType): FunctionType {
  const returns = decl.returns === undefined ? inferred : decl.returns === "Void" ? { kind: "void" as const } : scalarType(decl.returns);

  return { kind: "function", params: decl.params.map((param) => fromAnnotation(param.annotation, structs)), returns };
}

/**
 * Reports whether a value of one static type may be used where another is expected. Unknown matches anything, and array lengths are not compared.
 * @param actual - The type of the value.
 * @param expected - The type the context requires.
 * @returns True when the types agree, or when either is unknown.
 */
export function compatible(actual: SType, expected: SType): boolean {
  if (actual.kind === "unknown" || expected.kind === "unknown") {
    return true;
  }

  if (actual.kind === "int" && expected.kind === "int") {
    return actual.type === expected.type;
  }

  if (actual.kind === "array" && expected.kind === "array") {
    return compatible(actual.element, expected.element);
  }

  if (actual.kind === "record" && expected.kind === "record") {
    return actual.struct === expected.struct && sameFields(actual.fields, expected.fields);
  }

  if (actual.kind === "function" && expected.kind === "function") {
    return sameSignature(actual, expected);
  }

  if (actual.kind === "reference" && expected.kind === "reference") {
    return true;
  }

  if (actual.kind === "number" && expected.kind === "int" && expected.type === PLAIN_NUMBER_DEFAULT) {
    return true;
  }

  return actual.kind === expected.kind;
}

/**
 * Reports whether a value matches an annotated type, which also compares the length of an array.
 * @param actual - The type of the value.
 * @param expected - The annotated type.
 * @returns True when the value matches.
 */
export function matchesAnnotationType(actual: SType, expected: SType): boolean {
  if (!compatible(actual, expected)) {
    return false;
  }

  return actual.kind !== "array" || expected.kind !== "array" || actual.length === undefined || expected.length === undefined || actual.length === expected.length;
}

/**
 * Describes a static type for an error message.
 * @param type - The type to describe.
 * @returns A phrase such as "a number" or "an array".
 */
export function describeType(type: SType): string {
  if (type.kind === "unknown") {
    return "a value of an unknown type";
  }

  if (type.kind === "number") {
    return "a number";
  }

  if (type.kind === "int") {
    return `a ${type.type}`;
  }

  if (type.kind === "bool") {
    return "a boolean";
  }

  if (type.kind === "string") {
    return "a string";
  }

  if (type.kind === "void") {
    return "a Void";
  }

  if (type.kind === "array") {
    return "an array";
  }

  if (type.kind === "record") {
    return type.struct === undefined ? "a record" : `a ${type.struct}`;
  }

  if (type.kind === "reference") {
    return "a reference";
  }

  return "a function";
}

/**
 * Reports whether an operand type is a sized integer type that has no negative values.
 * @param type - The integer type to test.
 * @returns True when the type is unsigned.
 */
export function isUnsigned(type: IntType): boolean {
  return INT_RANGES[type].min === 0n;
}

function sameFields(left: Map<string, SType>, right: Map<string, SType>): boolean {
  return left.size === right.size && [...left].every(([name, type]) => {
    const other = right.get(name);

    return other !== undefined && compatible(type, other);
  });
}

function sameSignature(left: FunctionType, right: FunctionType): boolean {
  if (left.params.length !== right.params.length) {
    return false;
  }

  const params = left.params.every((param, index) => {
    const other = right.params[index];

    return other !== undefined && compatible(param, other);
  });

  if (left.returns === undefined || right.returns === undefined) {
    return params && left.returns === right.returns;
  }

  return params && compatible(left.returns, right.returns);
}
