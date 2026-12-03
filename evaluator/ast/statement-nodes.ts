import type { TypeAnnotation } from "./annotation.ts";
import type { FunctionParam } from "./atoms.ts";

/** A let declaration binding a name to a value or a reference. */
export interface LetNode<V> {
  /** Discriminant for declarations. */
  kind: "let";
  /** The declared name. */
  name: string;
  /** The value, an expression or a reference. */
  value: V;
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Whether the declaration is marked out, so that other modules can read it. */
  exported: boolean;
  /** Whether the name is a hidden binding that the parser made, which no identifier can spell. */
  hidden?: true;
  /** Zero-based source index of the let keyword. */
  position: number;
  /** Zero-based source index of the declared name. */
  namePosition: number;
  /** The type written after the name's colon, if any. */
  annotation?: TypeAnnotation;
}

/** An assignment to a let mut name. */
export interface AssignNode<E> {
  /** Discriminant for assignments. */
  kind: "assign";
  /** The assigned name. */
  name: string;
  /** The assigned value. For `+=`, this is the expression `name + operand`, whose second operand is the value added. */
  value: E;
  /** Whether the statement was written with `+=`. */
  compound: boolean;
  /** Zero-based source index of the name. */
  position: number;
}

/** An assignment through a mutable reference, `*name = value;`. */
export interface AssignThroughNode<E> {
  /** Discriminant for assignments through references. */
  kind: "assignThrough";
  /** The name holding the reference. */
  name: string;
  /** The assigned value. */
  value: E;
  /** Zero-based source index of the name. */
  position: number;
}

/** An assignment to one element or field of a let mut value, `target = value;`. */
export interface AssignPlaceNode<T, E> {
  /** Discriminant for assignments to elements and fields. */
  kind: "assignPlace";
  /** The element or field written. */
  target: T;
  /** The assigned value. */
  value: E;
  /** Zero-based source index of the target's first name. */
  position: number;
}

/** A function declaration, `fn name(params) : Type => body;`, which binds the name to the function in its block. */
export interface FunctionNode<E> {
  /** Discriminant for function declarations. */
  kind: "fn";
  /** The function's name. */
  name: string;
  /** The parameters, in order. */
  params: FunctionParam[];
  /** The type the body must give, which may be a reference type. Absent when the result type is inferred from the body. */
  returnType?: TypeAnnotation;
  /** The expression the function gives. It may name the parameters and any name visible where the function is declared. */
  body: E;
  /** Zero-based source index of the fn keyword. */
  position: number;
}

/** A braced block used as a statement. It runs its statements in its own scope and produces no value. */
export interface BlockStatementNode<S> {
  /** Discriminant for block statements. */
  kind: "block";
  /** The statements, in source order. */
  statements: S[];
  /** Zero-based source index of the opening brace. */
  position: number;
}

/** An if whose branches are both block statements. It runs one of them and produces no value. */
export interface IfStatementNode<E, B> {
  /** Discriminant for if statements. */
  kind: "if";
  /** The boolean condition. */
  condition: E;
  /** The block run when the condition is true. */
  then: B;
  /** The block run when the condition is false. */
  otherwise: B;
  /** Zero-based source index of the `if` keyword. */
  position: number;
}

/** A while loop. It runs its body while the condition holds and produces no value. */
export interface WhileNode<E, B> {
  /** Discriminant for while statements. */
  kind: "while";
  /** The boolean condition, checked before each run of the body. */
  condition: E;
  /** The block run on each iteration. */
  body: B;
  /** Zero-based source index of the while keyword. */
  position: number;
}

/** A type alias, `type Name = Type;`, which gives a declared type a second name in its block. */
export interface TypeAliasNode {
  /** Discriminant for type aliases. */
  kind: "typeAlias";
  /** The alias's name. */
  name: string;
  /** The type the name stands for, which later passes replace at each use. */
  target: TypeAnnotation;
  /** Zero-based source index of the type keyword. */
  position: number;
  /** Zero-based source index of the alias's name. */
  namePosition: number;
}

/** Statements followed by the final expression that gives the body its value. */
export interface BodyNode<E, S> {
  /** The statements, in source order. */
  statements: S[];
  /** The final expression. */
  result: E;
}
