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

// A struct type: its name, and its fields in declaration order. Two structs are the same type only when they are the
// same declaration, so the type is compared by identity.
export type StructField = { readonly name: string; readonly type: Ty; readonly mutable: boolean };
// A function's parameter types and return type. The return type is undefined until the body fixes it.
// 'writesOuter' is the outermost scope the function writes, when that scope is outside the function's own body.
export type FnSig = { readonly params: readonly Ty[]; returnType: Ty | undefined; writesOuter?: number };

// A function declared in the block of a struct's 'this': a member that 'value.NAME(args)' calls.
export type StructMember = { readonly name: string; readonly sig: FnSig };

// The members are replaced when a function's body is checked again, so every 'this' of a pass sees that pass's signatures.
export type StructType = { readonly struct: string; readonly fields: readonly StructField[]; members: readonly StructMember[] };

// A type named in an annotation, before the name is resolved to a struct declared in scope.
export type NamedType = { readonly named: string };

// Any static type: a scalar name, a reference, an array, a struct, or a name not yet resolved.
export type Ty = TypeName | RefType | ArrayType | StructType | NamedType;

export const isRefType = (ty: Ty): ty is RefType => typeof ty === "object" && "target" in ty;
export const isArrayType = (ty: Ty): ty is ArrayType => typeof ty === "object" && "element" in ty;
export const isStructType = (ty: Ty): ty is StructType => typeof ty === "object" && "struct" in ty;
export const isNamedType = (ty: Ty): ty is NamedType => typeof ty === "object" && "named" in ty;

// Whether a value of the type holds a reference, directly or in an array. A struct never does: it is built from values.
export const holdsReference = (ty: Ty): boolean => isRefType(ty) || (isArrayType(ty) && holdsReference(ty.element));

export const tyText = (ty: Ty): string => {
  if (typeof ty === "string") return ty;
  if (isArrayType(ty)) return `[${tyText(ty.element)}; ${ty.length}]`;
  if (isStructType(ty)) return ty.struct;
  if (isNamedType(ty)) return ty.named;
  return `*${ty.mutable ? "mut " : ""}${ty.target}`;
};

export const sameTy = (a: Ty, b: Ty): boolean => {
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (isArrayType(a) || isArrayType(b)) {
    if (!isArrayType(a) || !isArrayType(b)) return false;
    return a.length === b.length && sameTy(a.element, b.element);
  }
  if (isStructType(a) || isStructType(b)) return a === b;
  if (isNamedType(a) || isNamedType(b)) return isNamedType(a) && isNamedType(b) && a.named === b.named;
  return isRefType(a) && isRefType(b) && a.target === b.target && a.mutable === b.mutable;
};
