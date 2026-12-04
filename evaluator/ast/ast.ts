import type { DerefExpr, EnumDeclaration, LiteralExpr, NameExpr, RefExpr, StructDeclaration, ThisExpr, VariantExpr } from "./atoms.ts";
import type { ArrayNode, BlockNode, CallNode, ChainNode, CompareNode, FieldInitNode, FieldNode, IfNode, IndexNode, IsNode, LinkNode, MatchCaseNode, MatchNode, NegateNode, NotNode, StructLiteralNode } from "./nodes.ts";
import type {
    AssignNode,
    AssignPlaceNode,
    AssignThroughNode,
    BlockStatementNode,
    BodyNode,
    FunctionNode,
    IfStatementNode,
    LetNode,
    TypeAliasNode,
    WhileNode,
} from "./statement-nodes.ts";

export type { CompareOp } from "../../lexer/tokens.ts";
export type { DerefExpr, EnumDeclaration, FieldDeclaration, FunctionParam, LiteralExpr, NameExpr, Operand, RefExpr, Scalar, StructDeclaration, ThisExpr, VariantExpr, VariantValue } from "./atoms.ts";
export type { LinkOp } from "./nodes.ts";

/** An array literal, `[a, b, c]`. */
export type ArrayExpr = ArrayNode<Expr>;
/** A read of one element of an array. */
export type IndexExpr = IndexNode<Expr>;
/** A read of one field of a struct. */
export type FieldExpr = FieldNode<Expr>;
/** One field given in a struct literal. */
export type FieldInit = FieldInitNode<Expr>;
/** A struct literal. */
export type StructLiteralExpr = StructLiteralNode<Expr>;
/** An argument of a call: a value, or a reference for a parameter that takes one. */
export type CallArg = Expr | RefExpr;
/** A call of a declared function, which gives the function's result. */
export type CallExpr = CallNode<CallArg, Expr>;
/** One operator and the operand that follows it in a chain. */
export type Link = LinkNode<Expr>;
/** A negation of a number. */
export type NegateExpr = NegateNode<Expr>;
/** A logical negation. */
export type NotExpr = NotNode<Expr>;
/** Operands joined by operators of one precedence level. */
export type ChainExpr = ChainNode<Expr>;
/** A comparison of two operands. */
export type CompareExpr = CompareNode<Expr>;
/** A braced block used as an expression. */
export type BlockExpr = BlockNode<Body>;
/** A conditional, `if (condition) then else otherwise`. */
export type IfExpr = IfNode<Expr>;
/** One case of a match. */
export type MatchCase = MatchCaseNode<Expr>;
/** A match on a scalar. */
export type MatchExpr = MatchNode<Expr>;

/** A type test, `operand is Name`. */
export type IsExpr = IsNode<Expr>;

/** A parsed expression. The parser has checked its types, so evaluation only computes values. */
export type Expr =
  | LiteralExpr
  | NameExpr
  | ThisExpr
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
  | CallExpr
  | VariantExpr
  | IsExpr
  | FunctionDeclaration;

/** A let declaration binding a name to a value or a reference. */
export type LetStatement = LetNode<Expr | RefExpr>;
/** An assignment to a let mut name. */
export type AssignStatement = AssignNode<Expr>;
/** An assignment through a mutable reference, `*name = value;`. */
export type AssignThroughStatement = AssignThroughNode<Expr>;
/** An assignment to one element or field of a let mut value. */
export type AssignPlaceStatement = AssignPlaceNode<IndexExpr | FieldExpr, Expr>;
/** A function declaration, `fn name(params) : Type => body;`, which binds the name to the function in its block. */
export type FunctionDeclaration = FunctionNode<Expr>;
/** A braced block used as a statement. */
export type BlockStatement = BlockStatementNode<Statement>;
/** An if whose branches are both block statements. */
export type IfStatement = IfStatementNode<Expr, BlockStatement>;
/** A while loop. */
export type WhileStatement = WhileNode<Expr, BlockStatement>;
/** A type alias, `type Name = Type;`. */
export type TypeAliasStatement = TypeAliasNode;

/** One statement of a body. */
export type Statement =
  | LetStatement
  | AssignStatement
  | AssignThroughStatement
  | AssignPlaceStatement
  | StructDeclaration
  | EnumDeclaration
  | FunctionDeclaration
  | BlockStatement
  | IfStatement
  | WhileStatement
  | TypeAliasStatement;

/** Statements followed by the final expression that gives the body its value. */
export type Body = BodyNode<Expr, Statement>;
