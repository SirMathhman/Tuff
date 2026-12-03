import type { TypeAnnotation } from "./annotation.ts";
import type { Num } from "./numeric.ts";

/** One value of an enum: the enum's name and the variant chosen. Two variants are equal only when both names match. */
export interface VariantValue {
  /** Discriminant for enum values. */
  kind: "variant";
  /** The name of the enum the variant belongs to. */
  enum: string;
  /** The name of the variant. */
  variant: string;
  /** The declaration of the enum the variant was named in, set when the variant is evaluated. Two variants share an enum type only when they share it. */
  declaration?: EnumDeclaration;
}

/** A plain value: a number, which carries its type, a boolean, or a variant of an enum. */
export type Scalar = Num | boolean;

/** A value an expression can produce at run time: a number, a boolean, or a variant of an enum. */
export type Operand = Scalar | VariantValue;

/**
 * Reports whether a scalar is a number, which is neither a boolean nor a variant.
 * @param value The scalar.
 * @returns True if the scalar is a number.
 */
export function isNum(value: Operand): value is Num {
  return typeof value === "object" && !("kind" in value);
}

/**
 * Reports whether a scalar is a variant of an enum.
 * @param value The scalar.
 * @returns True if the scalar is a variant.
 */
export function isVariantValue(value: Operand): value is VariantValue {
  return typeof value === "object" && "kind" in value;
}

/** A reference to one variant of an enum, `Name::Variant`, which gives that variant as a value. */
export interface VariantExpr {
  /** Discriminant for variant references. */
  kind: "variant";
  /** The enum's name. */
  enumName: string;
  /** The variant's name. */
  variant: string;
  /** Zero-based source index of the enum's name. */
  position: number;
}

/** An enum declaration, which names a type and lists its variants. */
export interface EnumDeclaration {
  /** Discriminant for enum declarations. */
  kind: "enum";
  /** The enum's name. */
  name: string;
  /** The variants, in declaration order. */
  variants: string[];
  /** Zero-based source index of the enum keyword. */
  position: number;
}

/** A number or boolean literal. */
export interface LiteralExpr {
  /** Discriminant for literals. */
  kind: "literal";
  /** The literal's value: a number, which carries its type, or a boolean. Enum variants are named by VariantExpr instead. */
  value: Num | boolean;
  /** Zero-based source index of the literal. */
  position: number;
}

/** How a name read is written: a plain name, or this.name, which reads a name in scope but not an imported module. */
export type NameScope = "visible" | "this";

/** A read of a name, which holds a scalar, an array or a struct. */
export interface NameExpr {
  /** Discriminant for name reads. */
  kind: "name";
  /** The name read. */
  name: string;
  /** Zero-based source index of the name. */
  position: number;
  /** How the read is written, which decides whether an imported module may be read. */
  scope: NameScope;
  /** Whether the name is a hidden binding that the parser made, such as the record of a method call, which no identifier can spell. */
  hidden?: true;
}

/** A read of the scalar that a reference points at, `*name`. */
export interface DerefExpr {
  /** Discriminant for dereferences. */
  kind: "deref";
  /** The name holding the reference. */
  name: string;
  /** Zero-based source index of the name. */
  position: number;
}

/** A `&name` or `&mut name` value in a let declaration. */
export interface RefExpr {
  /** Discriminant for reference values. */
  kind: "ref";
  /** The name the reference points at. */
  name: string;
  /** Whether the reference was created with `&mut`. */
  mutable: boolean;
  /** Zero-based source index of the ampersand. */
  position: number;
}

/** One field of a struct declaration, with its type. */
export interface FieldDeclaration {
  /** The field's name. */
  name: string;
  /** Whether the field was declared with mut, which allows assignment to it. */
  mutable: boolean;
  /** The field's type. */
  annotation: TypeAnnotation;
  /** Zero-based source index of the field's name. */
  position: number;
}

/** A struct declaration, which names a record type and its fields. */
export interface StructDeclaration {
  /** Discriminant for struct declarations. */
  kind: "struct";
  /** The struct's name. */
  name: string;
  /** The fields, in declaration order. */
  fields: FieldDeclaration[];
  /** Zero-based source index of the struct keyword. */
  position: number;
}

/** One parameter of a function: its name, and the type it takes, which may be a reference. */
export interface FunctionParam {
  /** The parameter's name, bound inside the function's body. */
  name: string;
  /** The type written after the colon, which may be a reference type such as &I32. */
  annotation: TypeAnnotation;
  /** Zero-based source index of the parameter's name. */
  position: number;
}

/** The name given to the record that a bare this evaluates to. It is not a valid identifier, so no declared struct can have it. */
export const RECORD_NAME = "{this}";

/** A bare this, which evaluates to a record of the names that the innermost block declares. */
export interface ThisExpr {
  /** Discriminant for bare this reads. */
  kind: "this";
  /** Zero-based source index of the this keyword. */
  position: number;
}
