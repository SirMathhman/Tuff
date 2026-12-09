import type {
  ArrayShape,
  FunctionTypeAnnotation,
  LiteralType,
  Refinement,
  TypePointerLevel,
} from "./ast.ts";

export { isTypeName, parseTypeName } from "./annotations.ts";
export { parseWidthLimit } from "./type-parts.ts";

/** A parsed type name: pointer levels followed by a base name, an array shape, a slice, a tuple, or a function type. */
export interface ParsedTypeName {
  /** The conditions written after the type, where allowed; every one must hold. */
  refinements?: Refinement[] | undefined;
  /** The literal type '100U8' written in an 'is' test, where the value is demanded; undefined otherwise. */
  literalType?: LiteralType | undefined;
  /** The pointer levels written before the base name, outermost first. Empty for arrays, tuples, and function types. */
  pointers: TypePointerLevel[];
  /** The base type name or a declared struct name; for an array annotation, the element type name; empty for a slice, tuple, or function type. */
  name: string;
  /** The type arguments written between the name and any condition, as in 'Pair<I32>', or undefined when none were written. */
  typeArgs?: string[] | undefined;
  /** The declared length when the name is an array shape '[name; length]'. */
  array?: ArrayShape;
  /** The element annotation when the name is a slice '*[element]' or '*mut [element]'; the base name is empty. */
  slice?: ParsedTypeName;
  /** The element annotations when the name is a tuple '(T, U)'; at least two entries. */
  tuple?: ParsedTypeName[];
  /** The parameter and result annotations when the name is a function type '(T) => R'. */
  fn?: FunctionTypeAnnotation;
  /** The code-point count written as '[N]' right after a '*Str' handle, as in '*Str[4]'; undefined when none was written. */
  strLength?: number | undefined;
}
