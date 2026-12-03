import type { CompareOp } from "../../lexer/tokens.ts";

export type { CompareOp };

import type { Num } from "./numeric.ts";
import type { TypeAnnotation } from "./annotation.ts";

/** An array literal, `[a, b, c]`, whose elements are expressions of one type. */
export interface ArrayExpr {
  /** Discriminant for array literals. */
  kind: "array";
  /** The elements, in order. */
  elements: Expr[];
  /** Zero-based source index of the opening bracket. */
  position: number;
}

/** A read of one element of an array name, `name[index]`. */
export interface IndexExpr {
  /** Discriminant for element reads. */
  kind: "index";
  /** The array name. */
  name: string;
  /** The index expression. */
  index: Expr;
  /** Zero-based source index of the array name. */
  position: number;
}

/** A plain value: a number, which carries its type, or a boolean. */
export type Scalar = Num | boolean;

/** The operator joining one link of a chain. */
export type LinkOp = "+" | "-" | "*" | "/" | "&&" | "||";

/** One operator and the operand that follows it in a chain. */
export interface Link {
  /** The operator. */
  op: LinkOp;
  /** Zero-based source index of the operator. */
  position: number;
  /** The operand to the right of the operator. */
  operand: Expr;
}

/** A number or boolean literal. */
export interface LiteralExpr {
  /** Discriminant for literals. */
  kind: "literal";
  /** The literal's value. */
  value: Scalar;
  /** Zero-based source index of the literal. */
  position: number;
}

/** A negation of a number, `-operand`, which keeps the operand's type. */
export interface NegateExpr {
  /** Discriminant for negations of numbers. */
  kind: "negate";
  /** The negated operand. */
  operand: Expr;
  /** Zero-based source index of the minus sign. */
  position: number;
}

/** A read of a name bound to a scalar. */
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

/** A logical negation, `!operand`. */
export interface NotExpr {
  /** Discriminant for negations. */
  kind: "not";
  /** The negated operand. */
  operand: Expr;
  /** Zero-based source index of the exclamation mark. */
  position: number;
}

/** Operands joined by operators of one precedence level, folded left to right. */
export interface ChainExpr {
  /** Discriminant for chains. */
  kind: "chain";
  /** The first operand. */
  first: Expr;
  /** The operators and operands that follow the first. */
  links: Link[];
}

/** A comparison of two operands. */
export interface CompareExpr {
  /** Discriminant for comparisons. */
  kind: "compare";
  /** The left operand. */
  left: Expr;
  /** The comparison operator. */
  op: CompareOp;
  /** The right operand. */
  right: Expr;
  /** Zero-based source index of the operator. */
  position: number;
}

/** A braced block used as an expression. */
export interface BlockExpr {
  /** Discriminant for blocks. */
  kind: "block";
  /** The block's statements and final expression. */
  body: Body;
}

/** A conditional, `if (condition) then else otherwise`. */
export interface IfExpr {
  /** Discriminant for conditionals. */
  kind: "if";
  /** The boolean condition. */
  condition: Expr;
  /** The branch taken when the condition is true. */
  then: Expr;
  /** The branch taken when the condition is false. */
  otherwise: Expr;
  /** Zero-based source index of the `if` keyword. */
  position: number;
}

/** One case of a match: a literal to compare with, or "_" for any value, and the expression it gives. */
export interface MatchCase {
  /** The literal the scrutinee must equal, or "_" to match any value. */
  pattern: Scalar | "_";
  /** The expression the case evaluates when it matches. */
  body: Expr;
  /** Zero-based source index of the pattern. */
  position: number;
}

/** A match on a scalar, which runs the body of the first case whose pattern matches. */
export interface MatchExpr {
  /** Discriminant for match expressions. */
  kind: "match";
  /** The value compared with each pattern. */
  scrutinee: Expr;
  /** The cases, tried in order. */
  cases: MatchCase[];
  /** Zero-based source index of the match keyword. */
  position: number;
  /** Zero-based source index of the closing brace. */
  closing: number;
}

/** A parsed expression. The parser has checked its types, so evaluation only computes values. */
export type Expr =
  | LiteralExpr
  | NameExpr
  | DerefExpr
  | NotExpr
  | NegateExpr
  | ChainExpr
  | CompareExpr
  | BlockExpr
  | IfExpr
  | MatchExpr
  | ArrayExpr
  | IndexExpr;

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

/** A let declaration binding a name to a value or a reference. */
export interface LetStatement {
  /** Discriminant for declarations. */
  kind: "let";
  /** The declared name. */
  name: string;
  /** The value, an expression or a reference. */
  value: Expr | RefExpr;
  /** Whether the name was declared with let mut. */
  mutable: boolean;
  /** Zero-based source index of the let keyword. */
  position: number;
  /** Zero-based source index of the declared name. */
  namePosition: number;
  /** The type written after the name's colon, if any. */
  annotation?: TypeAnnotation;
}

/** An assignment to a let mut name. */
export interface AssignStatement {
  /** Discriminant for assignments. */
  kind: "assign";
  /** The assigned name. */
  name: string;
  /** The assigned value. For `+=`, this is the expression `name + operand`, whose second operand is the value added. */
  value: Expr;
  /** Whether the statement was written with `+=`. */
  compound: boolean;
  /** Zero-based source index of the name. */
  position: number;
}

/** An assignment through a mutable reference, `*name = value;`. */
export interface AssignThroughStatement {
  /** Discriminant for assignments through references. */
  kind: "assignThrough";
  /** The name holding the reference. */
  name: string;
  /** The assigned value. */
  value: Expr;
  /** Zero-based source index of the name. */
  position: number;
}

/** A braced block used as a statement. It runs its statements in its own scope and produces no value. */
export interface BlockStatement {
  /** Discriminant for block statements. */
  kind: "block";
  /** The statements, in source order. */
  statements: Statement[];
  /** Zero-based source index of the opening brace. */
  position: number;
}

/** An if whose branches are both block statements. It runs one of them and produces no value. */
export interface IfStatement {
  /** Discriminant for if statements. */
  kind: "if";
  /** The boolean condition. */
  condition: Expr;
  /** The block run when the condition is true. */
  then: BlockStatement;
  /** The block run when the condition is false. */
  otherwise: BlockStatement;
  /** Zero-based source index of the `if` keyword. */
  position: number;
}

/** A while loop. It runs its body while the condition holds and produces no value. */
export interface WhileStatement {
  /** Discriminant for while statements. */
  kind: "while";
  /** The boolean condition, checked before each run of the body. */
  condition: Expr;
  /** The block run on each iteration. */
  body: BlockStatement;
  /** Zero-based source index of the while keyword. */
  position: number;
}

/** One statement of a body. */
/** An assignment to one element of a let mut array, `name[index] = value;`. */
export interface AssignIndexStatement {
  /** Discriminant for element assignments. */
  kind: "assignIndex";
  /** The array name. */
  name: string;
  /** The index expression. */
  index: Expr;
  /** The assigned value. */
  value: Expr;
  /** Zero-based source index of the array name. */
  position: number;
}

/**
 *
 */
export type Statement = LetStatement | AssignStatement | AssignThroughStatement | AssignIndexStatement | BlockStatement | IfStatement | WhileStatement;

/** Statements followed by the final expression that gives the body its value. */
export interface Body {
  /** The statements, in source order. */
  statements: Statement[];
  /** The final expression. */
  result: Expr;
}
