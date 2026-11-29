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
 * An integer literal with the operator that precedes it.
 *
 * @purpose Pairs each term of a {@link Sum} with the operator that combines it.
 */
export interface Term {
  op: "+" | "-";
  value: number;
}

/**
 * A sum of integer literals.
 *
 * @purpose Represents a `+`/`-`-separated sequence of integers in the Tuff AST.
 */
export interface Sum {
  kind: "sum";
  terms: Term[];
}

/**
 * A node in the Tuff abstract syntax tree.
 *
 * @purpose The union of all expression node types the parser can produce.
 */
export type Expression = IntLiteral | Sum;
