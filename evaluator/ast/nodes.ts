import type { CompareOp } from "../../lexer/tokens.ts";
import type { NameExpr, NameScope, Operand } from "./atoms.ts";
import type { TypeAnnotation } from "./annotation.ts";

/** An array literal, `[a, b, c]`, whose elements are expressions of one type. */
export interface ArrayNode<E> {
  /** Discriminant for array literals. */
  kind: "array";
  /** The elements, in order. */
  elements: E[];
  /** Zero-based source index of the opening bracket. */
  position: number;
}

/** A read of one element of an array, `base[index]`. */
export interface IndexNode<E> {
  /** Discriminant for element reads. */
  kind: "index";
  /** The array: a name, a field, or another element read. */
  base: E;
  /** The index expression. */
  index: E;
  /** Zero-based source index of the opening bracket. */
  position: number;
}

/** A read of one field of a struct, `base.name`. */
export interface FieldNode<E> {
  /** Discriminant for field reads. */
  kind: "field";
  /** The struct: a name or another field read. */
  base: E;
  /** The field's name. */
  name: string;
  /** Zero-based source index of the dot. */
  position: number;
}

/** One field given in a struct literal, with its value. */
export interface FieldInitNode<E> {
  /** The field's name. */
  name: string;
  /** The value given to the field. */
  value: E;
  /** Zero-based source index of the field's name. */
  position: number;
}

/** A struct literal, `Name { field : value, ... }`, which gives every field of the struct once. */
export interface StructLiteralNode<E> {
  /** Discriminant for struct literals. */
  kind: "structLiteral";
  /** The struct's name. */
  name: string;
  /** The fields given, in the order written. */
  fields: FieldInitNode<E>[];
  /** Zero-based source index of the struct's name. */
  position: number;
}

/** A call of a declared function, `name(arg, ...)`, which gives the function's result. */
export interface CallNode<A, C> {
  /** Discriminant for calls. */
  kind: "call";
  /** The function's name. */
  name: string;
  /** The arguments, in the order of the parameters. */
  args: A[];
  /** Zero-based source index of the function's name. */
  position: number;
  /** How the name is written, which decides whether a module read is filtered out. */
  scope: NameScope;
  /** For a method call, `record.name(...)`, the name of the record whose function is called. Absent for a plain call. */
  receiver?: NameExpr;
  /** For a call of the function a call returns, `f(a)(b)`, the call that returns the function. The name is empty and there is no receiver. */
  callee?: C;
}

/** The operator joining one link of a chain. */
export type LinkOp = "+" | "-" | "*" | "/" | "&&" | "||";

/** One operator and the operand that follows it in a chain. */
export interface LinkNode<E> {
  /** The operator. */
  op: LinkOp;
  /** Zero-based source index of the operator. */
  position: number;
  /** The operand to the right of the operator. */
  operand: E;
}

/** A negation of a number, `-operand`, which keeps the operand's type. */
export interface NegateNode<E> {
  /** Discriminant for negations of numbers. */
  kind: "negate";
  /** The negated operand. */
  operand: E;
  /** Zero-based source index of the minus sign. */
  position: number;
}

/** A logical negation, `!operand`. */
export interface NotNode<E> {
  /** Discriminant for negations. */
  kind: "not";
  /** The negated operand. */
  operand: E;
  /** Zero-based source index of the exclamation mark. */
  position: number;
}

/** Operands joined by operators of one precedence level, folded left to right. */
export interface ChainNode<E> {
  /** Discriminant for chains. */
  kind: "chain";
  /** The first operand. */
  first: E;
  /** The operators and operands that follow the first. */
  links: LinkNode<E>[];
}

/** A comparison of two operands. */
export interface CompareNode<E> {
  /** Discriminant for comparisons. */
  kind: "compare";
  /** The left operand. */
  left: E;
  /** The comparison operator. */
  op: CompareOp;
  /** The right operand. */
  right: E;
  /** Zero-based source index of the operator. */
  position: number;
}

/** A braced block used as an expression, whose body is given by the type parameter. */
export interface BlockNode<B> {
  /** Discriminant for blocks. */
  kind: "block";
  /** The block's statements and final expression. */
  body: B;
}

/** A conditional, `if (condition) then else otherwise`. */
export interface IfNode<E> {
  /** Discriminant for conditionals. */
  kind: "if";
  /** The boolean condition. */
  condition: E;
  /** The branch taken when the condition is true. */
  then: E;
  /** The branch taken when the condition is false. */
  otherwise: E;
  /** Zero-based source index of the `if` keyword. */
  position: number;
}

/** One case of a match: a literal to compare with, or "_" for any value, and the expression it gives. */
export interface MatchCaseNode<E> {
  /** The literal the scrutinee must equal, or "_" to match any value. */
  pattern: Operand | "_";
  /** The expression the case evaluates when it matches. */
  body: E;
  /** Zero-based source index of the pattern. */
  position: number;
}

/** A match on a scalar, which runs the body of the first case whose pattern matches. */
export interface MatchNode<E> {
  /** Discriminant for match expressions. */
  kind: "match";
  /** The value compared with each pattern. */
  scrutinee: E;
  /** The cases, tried in order. */
  cases: MatchCaseNode<E>[];
  /** Zero-based source index of the match keyword. */
  position: number;
  /** Zero-based source index of the closing brace. */
  closing: number;
}

/** A test of a value against a number type or Bool, `operand is Name`. */
export interface IsNode<E> {
  /** Discriminant for type tests. */
  kind: "is";
  /** The value tested. */
  operand: E;
  /** The type name written after is. */
  target: TypeAnnotation;
  /** Zero-based source index of the is keyword. */
  position: number;
}
