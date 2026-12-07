/** An AST node representing a numeric literal. */
export interface LiteralNode {
  /** The discriminant tag for this node type. */
  kind: "literal";
  /** The numeric value. */
  value: number;
}

/** An AST node representing a boolean literal. */
export interface BooleanLiteralNode {
  /** The discriminant tag for this node type. */
  kind: "booleanLiteral";
  /** The boolean value. */
  value: boolean;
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
  operator: "+" | "-" | "*" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">=";
  /** The left operand. */
  left: AstNode;
  /** The right operand. */
  right: AstNode;
}

/** An AST node representing a variable declaration. */
export interface VariableDeclNode {
  /** The discriminant tag for this node type. */
  kind: "variableDecl";
  /** The variable name. */
  name: string;
  /** Whether the variable is mutable. */
  mutable: boolean;
  /** The initializer expression. */
  init: AstNode;
}

/** An AST node representing a variable assignment. */
export interface AssignNode {
  /** The discriminant tag for this node type. */
  kind: "assign";
  /** The variable name to assign to. */
  name: string;
  /** The value to assign. */
  value: AstNode;
}

/** An AST node representing compound assignment (x += value, x -= value, etc.). */
export interface CompoundAssignNode {
  /** The discriminant tag for this node type. */
  kind: "compoundAssign";
  /** The variable name to assign to. */
  name: string;
  /** The compound assignment operator. */
  operator: "+" | "-" | "*" | "/" | "%";
  /** The value to combine and assign. */
  value: AstNode;
}

/** An AST node representing dereference assignment (*x = value). */
export interface DerefAssignNode {
  /** The discriminant tag for this node type. */
  kind: "derefAssign";
  /** The expression that evaluates to a reference. */
  target: AstNode;
  /** The value to assign. */
  value: AstNode;
}

/** An AST node representing a variable reference. */
export interface VariableRefNode {
  /** The discriminant tag for this node type. */
  kind: "variableRef";
  /** The variable name. */
  name: string;
}

/** An AST node representing taking a reference to a variable. */
export interface RefNode {
  /** The discriminant tag for this node type. */
  kind: "ref";
  /** Whether this is a mutable reference. */
  mutable: boolean;
  /** The variable name being referenced. */
  name: string;
}

/** An AST node representing dereferencing a reference. */
export interface DerefNode {
  /** The discriminant tag for this node type. */
  kind: "deref";
  /** The expression that evaluates to a reference. */
  operand: AstNode;
}

/** An AST node representing an if-else expression. Branches are expressions only. */
export interface IfElseNode {
  /** The discriminant tag for this node type. */
  kind: "ifElse";
  /** The condition expression. */
  condition: AstNode;
  /** The expression to evaluate if condition is true. */
  consequent: AstNode;
  /** The expression to evaluate if condition is false. Undefined when there is no 'else' branch. */
  alternate?: AstNode;
}

/** An AST node representing an if-else statement. Branches are statements and produce no value. */
export interface IfStatementNode {
  /** The discriminant tag for this node type. */
  kind: "ifStatement";
  /** The condition expression. */
  condition: AstNode;
  /** The statement to execute if condition is true. */
  consequent: StatementNode;
  /** The statement to execute if condition is false. Undefined when there is no 'else' branch. */
  alternate?: StatementNode;
}

/** An AST node representing a while loop statement. Produces no value. */
export interface WhileNode {
  /** The discriminant tag for this node type. */
  kind: "while";
  /** The condition expression. Must evaluate to a boolean. */
  condition: AstNode;
  /** The body statement executed on each iteration. */
  body: StatementNode;
}

/** An AST node representing a block of statements. */
export interface BlockNode {
  /** The discriminant tag for this node type. */
  kind: "block";
  /** The statements in the block. */
  body: StatementNode[];
}

/** An AST node representing a sequence of statements. */
export interface ProgramNode {
  /** The discriminant tag for this node type. */
  kind: "program";
  /** The statements in the program. */
  body: StatementNode[];
}

/** An expression node — the subset of AST nodes that parseExpression can return. */
export type ExpressionNode =
  | LiteralNode
  | BooleanLiteralNode
  | UnaryNode
  | BinaryNode
  | VariableRefNode
  | RefNode
  | DerefNode
  | IfElseNode;

/** A statement in the AST. */
export type StatementNode =
  | VariableDeclNode
  | AssignNode
  | CompoundAssignNode
  | DerefAssignNode
  | ExpressionNode
  | BlockNode
  | IfStatementNode
  | WhileNode;

/** A node in the abstract syntax tree produced by parsing. */
export type AstNode = ExpressionNode | BlockNode;
