import type { CompareOp } from "../../lexer/tokens.ts";
import type { TypeAnnotation } from "./annotation.ts";
import type { DerefExpr, FunctionParam, LiteralExpr, NameExpr, RefExpr, Scalar, StructDeclaration } from "./atoms.ts";

export type { CompareOp };
export type { DerefExpr, FieldDeclaration, FunctionParam, LiteralExpr, NameExpr, RefExpr, Scalar, StructDeclaration } from "./atoms.ts";

/** An array literal, `[a, b, c]`, whose elements are expressions of one type. */
export interface ArrayExpr {
  /** Discriminant for array literals. */
  kind: "array";
  /** The elements, in order. */
  elements: Expr[];
  /** Zero-based source index of the opening bracket. */
  position: number;
}

/** A read of one element of an array, `base[index]`. */
export interface IndexExpr {
  /** Discriminant for element reads. */
  kind: "index";
  /** The array: a name, a field, or another element read. */
  base: Expr;
  /** The index expression. */
  index: Expr;
  /** Zero-based source index of the opening bracket. */
  position: number;
}

/** A read of one field of a struct, `base.name`. */
export interface FieldExpr {
  /** Discriminant for field reads. */
  kind: "field";
  /** The struct: a name or another field read. */
  base: Expr;
  /** The field's name. */
  name: string;
  /** Zero-based source index of the dot. */
  position: number;
}

/** One field given in a struct literal, with its value. */
export interface FieldInit {
  /** The field's name. */
  name: string;
  /** The value given to the field. */
  value: Expr;
  /** Zero-based source index of the field's name. */
  position: number;
}

/** A struct literal, `Name { field : value, ... }`, which gives every field of the struct once. */
export interface StructLiteralExpr {
  /** Discriminant for struct literals. */
  kind: "structLiteral";
  /** The struct's name. */
  name: string;
  /** The fields given, in the order written. */
  fields: FieldInit[];
  /** Zero-based source index of the struct's name. */
  position: number;
}

/** An argument of a call: a value, or a reference for a parameter that takes one. */
export type CallArg = Expr | RefExpr;

/** A call of a declared function, `name(arg, ...)`, which gives the function's result. */
export interface CallExpr {
  /** Discriminant for calls. */
  kind: "call";
  /** The function's name. */
  name: string;
  /** The arguments, in the order of the parameters. */
  args: CallArg[];
  /** Zero-based source index of the function's name. */
  position: number;
}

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

/** A negation of a number, `-operand`, which keeps the operand's type. */
export interface NegateExpr {
  /** Discriminant for negations of numbers. */
  kind: "negate";
  /** The negated operand. */
  operand: Expr;
  /** Zero-based source index of the minus sign. */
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
  | IndexExpr
  | FieldExpr
  | StructLiteralExpr
  | CallExpr;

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

/** An assignment to one element or field of a let mut value, `target = value;`. */
export interface AssignPlaceStatement {
  /** Discriminant for assignments to elements and fields. */
  kind: "assignPlace";
  /** The element or field written. */
  target: IndexExpr | FieldExpr;
  /** The assigned value. */
  value: Expr;
  /** Zero-based source index of the target's first name. */
  position: number;
}

/** A function declaration, `fn name(params) : Type => body;`, which binds the name to the function in its block. */
export interface FunctionDeclaration {
  /** Discriminant for function declarations. */
  kind: "fn";
  /** The function's name. */
  name: string;
  /** The parameters, in order. */
  params: FunctionParam[];
  /** The type the body must give, which may be a reference type. */
  returnType: TypeAnnotation;
  /** The expression the function gives. It may name the parameters and any name visible where the function is declared. */
  body: Expr;
  /** Zero-based source index of the fn keyword. */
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
export type Statement =
  | LetStatement
  | AssignStatement
  | AssignThroughStatement
  | AssignPlaceStatement
  | StructDeclaration
  | FunctionDeclaration
  | BlockStatement
  | IfStatement
  | WhileStatement;

/** Statements followed by the final expression that gives the body its value. */
export interface Body {
  /** The statements, in source order. */
  statements: Statement[];
  /** The final expression. */
  result: Expr;
}
