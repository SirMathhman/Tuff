import type { TypeAnnotation } from "./annotation.ts";
import type { Num } from "./numeric.ts";

/** A plain value: a number, which carries its type, or a boolean. */
export type Scalar = Num | boolean;

/** A number or boolean literal. */
export interface LiteralExpr {
  /** Discriminant for literals. */
  kind: "literal";
  /** The literal's value. */
  value: Scalar;
  /** Zero-based source index of the literal. */
  position: number;
}

/** A read of a name, which holds a scalar, an array or a struct. */
export interface NameExpr {
  /** Discriminant for name reads. */
  kind: "name";
  /** The name read. */
  name: string;
  /** Zero-based source index of the name. */
  position: number;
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
