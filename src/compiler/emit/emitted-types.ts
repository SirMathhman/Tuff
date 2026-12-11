import type {
  BaseType,
  FnType,
  RefPointee,
  StructDeclaration,
  TypeName,
} from "../ast.ts";
import { emittedName } from "../namespace.ts";

// The struct declarations the scan collected, keyed by name: the
// annotation mapping resolves a struct name's generality through them —
// a generic struct annotated bare, annotations carrying no type
// arguments, instantiates as its unknown-parameter form. Set by
// emitProgram before the statements emit and read by the mapping at
// each parameter and interface field; emission is a single synchronous
// pass, so the map is written and read between programs without
// overlap.
let declaredStructs = new Map<string, StructDeclaration>();

/**
 * Sets the struct declarations the annotation mapping resolves a struct
 * name's generality through: emitProgram and emitModule call it with the
 * scan's collected declarations before the statements emit, and the
 * mapping reads them at each parameter and interface field. Emission is
 * a single synchronous pass, so the map is written and read between
 * programs without overlap.
 * @param structs - the scan's collected struct declarations
 */
export function setDeclaredStructs(structs: StructDeclaration[]): void {
  declaredStructs = new Map(
    structs.map((decl): [string, StructDeclaration] => [decl.name, decl])
  );
}

// The TypeScript counterpart of one Tuff type name: every integer name
// and the generic Int are numbers; Bool, Str, and Void map to their
// TypeScript counterparts.
function mapTypeName(name: TypeName): string {
  switch (name) {
    case "Bool":
      return "boolean";
    case "Str":
      return "string";
    case "Void":
      return "void";
    case "Int":
    case "U8":
    case "U16":
    case "U32":
    case "I8":
    case "I16":
    case "I32":
      return "number";
  }
  const unhandled: never = name;
  return unhandled;
}

// The TypeScript form of a reference's pointee: a type name maps
// directly, an array to its plain form — the length is a Tuff-level
// guarantee the annotation does not need — a pinned string to the string
// form for the same reason, a nested reference to the box interface
// again, and a global pointee to its pointee's form, since the
// qualifier describes storage, not a TypeScript shape.
function mapPointee(pointee: RefPointee): string {
  if (typeof pointee === "string") return mapTypeName(pointee);
  if (pointee.kind === "arrayType") return `${mapTypeName(pointee.element)}[]`;
  if (pointee.kind === "pinnedStringType") return "string";
  if (pointee.kind === "globalRefType") {
    return mapPointee(pointee.pointee);
  }
  if (pointee.kind === "mutRefType" || pointee.kind === "sharedRefType") {
    return `$TuffRef<${mapPointee(pointee.pointee)}>`;
  }
  const unvisited: never = pointee;
  return unvisited;
}

/**
 * The JavaScript form of a literal type's pinned value: the string
 * quoted with its escapes, the number or boolean plain — a character
 * pin's value is its code point, the number a character literal
 * evaluates to — and the Tuff-only integer suffix carrying no
 * JavaScript counterpart, as under every integer name.
 * @param value - the pinned literal value
 * @returns its JavaScript form
 */
export function literalValueText(value: string | number | boolean): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/**
 * The TypeScript annotation for one Tuff annotation type: the emitted
 * fn signatures and struct interfaces carry them, and the project's
 * lint rules require an explicit type annotation on every parameter.
 * The enclosing declaration's type parameters pass through by name;
 * every other shape maps by form — a type name to its TypeScript
 * counterpart, an array to a plain array type, a pinned string to the
 * string form, a reference to the box interface, a global reference to
 * its pointee's form (the qualifier describes storage, not a shape), a
 * struct to its interface name (a generic struct annotated bare to its
 * unknown-parameter instantiation), a function type to its TypeScript
 * form, and a literal type to its TypeScript literal.
 * @param type - the Tuff annotation type
 * @param typeParams - the enclosing declaration's type parameters
 * @returns the TypeScript annotation
 */
export function mapAnnotation(
  type: BaseType | FnType,
  typeParams: string[]
): string {
  if (typeof type === "string") return mapTypeName(type);
  if (type.kind === "arrayType") return `${mapTypeName(type.element)}[]`;
  if (type.kind === "structType") {
    if (typeParams.includes(type.name)) return type.name;
    if (type.typeArgs !== undefined) {
      const args = type.typeArgs
        .map((arg) => mapAnnotation(arg, typeParams))
        .join(", ");
      return `${emittedName(type.name)}<${args}>`;
    }
    const declared = declaredStructs.get(type.name);
    if (declared !== undefined && declared.typeParams.length > 0) {
      return `${emittedName(type.name)}<unknown>`;
    }
    return emittedName(type.name);
  }
  if (type.kind === "mutRefType" || type.kind === "sharedRefType") {
    return `$TuffRef<${mapPointee(type.pointee)}>`;
  }
  if (type.kind === "fnType") {
    // Tuff fn-type parameters carry no names, but the mapped type can
    // open with an identifier followed by `[` or `<` — an array type or
    // a generic instantiation — and TypeScript then reads that leading
    // identifier as the parameter name and fails to parse. Positional
    // names make every mapped shape parseable.
    const params = type.params
      .map((param, index) => `p${index}: ${mapAnnotation(param, typeParams)}`)
      .join(", ");
    return `(${params}) => ${mapAnnotation(type.returnType, typeParams)}`;
  }
  if (type.kind === "literalType") {
    return literalValueText(type.value);
  }
  if (type.kind === "pinnedStringType") return "string";
  if (type.kind === "globalRefType") {
    return mapAnnotation(type.pointee, typeParams);
  }
  if (type.kind === "unionType") {
    return type.members
      .map((member) => mapAnnotation(member, typeParams))
      .join(" | ");
  }
  const unvisited: never = type;
  return unvisited;
}