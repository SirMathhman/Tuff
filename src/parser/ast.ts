/** An AST node representing a numeric literal. */
export interface LiteralNode {
  /** The discriminant tag for this node type. */
  kind: "literal";
  /** The numeric value. */
  value: number;
}

/** An AST node representing a unary negation operation. */
export interface UnaryNode {
  /** The discriminant tag for this node type. */
  kind: "unary";
  /** The unary operator (always negation). */
  operator: "-";
  /** The operand to negate. */
  operand: AstNode;
}

/** An AST node representing a binary operation. */
export interface BinaryNode {
  /** The discriminant tag for this node type. */
  kind: "binary";
  /** The binary operator. */
  operator: "+" | "-" | "*" | "/" | "%";
  /** The left operand. */
  left: AstNode;
  /** The right operand. */
  right: AstNode;
}

/** A node in the abstract syntax tree produced by parsing. */
export type AstNode = LiteralNode | UnaryNode | BinaryNode;
