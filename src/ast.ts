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
 * A reference to a declared variable.
 *
 * @purpose Represents a use of a name bound by a {@link LetStatement}.
 */
export interface VarRef {
  kind: "var";
  name: string;
  position: number;
}

/**
 * A `let` binding statement.
 *
 * @purpose Binds a name to the value of an initializer expression.
 */
export interface LetStatement {
  kind: "let";
  name: string;
  initializer: Expression;
  position: number;
}

/**
 * A `{ }`-delimited block of statements.
 *
 * @purpose Groups let bindings and a final expression; the block's value is the final expression, or the last binding when there is none.
 */
export interface Block {
  kind: "block";
  lets: LetStatement[];
  tail: Expression | null;
  position: number;
}

/**
 * A node in the Tuff abstract syntax tree.
 *
 * @purpose The union of all expression node types the parser can produce.
 */
export type Expression = IntLiteral | BinaryOp | UnaryOp | VarRef | Block;

/**
 * A parsed Tuff program: zero or more let statements followed by an optional expression.
 *
 * @purpose The top-level shape of Tuff source; the program's value is the trailing expression, or the last binding when there is none.
 */
export interface Program {
  lets: LetStatement[];
  tail: Expression | null;
}
