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
 * A sum of integer literals.
 *
 * @purpose Represents a `+`-separated sequence of integers in the Tuff AST.
 */
export interface Sum {
  kind: "sum";
  terms: IntLiteral[];
}

/**
 * A node in the Tuff abstract syntax tree.
 *
 * @purpose The union of all expression node types the parser can produce.
 */
export type Expression = IntLiteral | Sum;
