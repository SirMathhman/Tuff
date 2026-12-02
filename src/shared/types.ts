// The type names, the static types and the operand type shared by the syntax tree and the checker.
// This module depends on nothing, so the tree never depends on the operations.

// The value of an expression: an integer or a boolean. References are never expression values.
// An integer is a number, or a BigInt when it lies beyond the safe range (only 64-bit literals reach it).
export type Operand = number | bigint | boolean;

// The names a type annotation or a literal suffix may use. The integer names are the suffixes.
export const TYPE_NAMES = ["U8", "U16", "U32", "U64", "I8", "I16", "I32", "I64", "Bool"] as const;
export type TypeName = (typeof TYPE_NAMES)[number];
export const isTypeName = (text: string): text is TypeName => (TYPE_NAMES as readonly string[]).includes(text);

// A reference type: '*T' for a shared reference, '*mut T' for a mutable one. Its target is a scalar type.
export type RefType = { readonly target: TypeName; readonly mutable: boolean };

// An array type: its element type and its length. The length is part of the type.
export type ArrayType = { readonly element: Ty; readonly length: number };

// Any static type: a scalar name, a reference type, or an array type.
export type Ty = TypeName | RefType | ArrayType;

export const isRefType = (ty: Ty): ty is RefType => typeof ty === "object" && "target" in ty;
export const isArrayType = (ty: Ty): ty is ArrayType => typeof ty === "object" && "element" in ty;

export const tyText = (ty: Ty): string => {
  if (typeof ty === "string") return ty;
  if (isArrayType(ty)) return `[${tyText(ty.element)}; ${ty.length}]`;
  return `*${ty.mutable ? "mut " : ""}${ty.target}`;
};

export const sameTy = (a: Ty, b: Ty): boolean => {
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (isArrayType(a) || isArrayType(b)) {
    if (!isArrayType(a) || !isArrayType(b)) return false;
    return a.length === b.length && sameTy(a.element, b.element);
  }
  return isRefType(a) && isRefType(b) && a.target === b.target && a.mutable === b.mutable;
};
