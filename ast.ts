/**
 * An integer literal node.
 *
 * @purpose Represents a single non-negative integer in the Tuff AST.
 */
export interface IntLiteral {
  kind: "int";
  value: number;
}

/**
 * A binary arithmetic operator.
 *
 * @purpose The set of operators a {@link BinaryOp} node can carry.
 */
export type BinOp = "+" | "-" | "*" | "/";

/**
 * A binary operation node.
 *
 * @purpose Represents two sub-expressions combined by an operator; the tree shape encodes precedence.
 */
export interface BinaryOp {
  kind: "binop";
  op: BinOp;
  left: Expression;
  right: Expression;
  position: number;
}

/**
 * A unary operation node.
 *
 * @purpose Represents a single sub-expression with an operator applied to it, such as negation.
 */
export interface UnaryOp {
  kind: "unary";
  op: "-";
  operand: Expression;
  position: number;
}

/**
 * A node in the Tuff abstract syntax tree.
 *
 * @purpose The union of all expression node types the parser can produce.
 */
export type Expression = IntLiteral | BinaryOp | UnaryOp;
