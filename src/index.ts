/**
 * The Tuff AST node types.
 *
 * @purpose Exposes the abstract syntax tree for consumers of the package.
 */
export type {
  ArrayAnnotation,
  ArrayLiteral,
  AssignExpression,
  BinaryOp,
  BinOp,
  BoolLiteral,
  CompOp,
  Comparison,
  Block,
  Expression,
  FieldAssign,
  IfExpression,
  IndexAssign,
  IndexExpression,
  IntLiteral,
  LetStatement,
  LogicalAnd,
  LogicalOr,
  NamespaceDef,
  Program,
  QualifiedRef,
  Statement,
  TypeAnnotation,
  TypeCheck,
  TypeName,
  UnaryOp,
  VarRef,
} from "./ast.ts";

/**
 * The structured diagnostic type and its formatter.
 *
 * @purpose Exposes the error model so callers can inspect or reformat diagnostics.
 */
export { formatError, type TuffError } from "./errors.ts";

/**
 * The Tuff interpreter entry point.
 *
 * @purpose Exposes the public API that turns Tuff source text into a result.
 */
export { interpretTuff } from "./interpreter.ts";

/**
 * A runtime value Tuff can hold: a number (integer or boolean) or a number array.
 *
 * @purpose Exposes the value type carried by {@link interpretTuff}'s success branch.
 */
export type { Value } from "./evaluator/index.ts";

/**
 * The lexical token type and the lexer.
 *
 * @purpose Exposes the lexer for consumers that need the token stream directly.
 */
export { lex, type Token } from "./lexer.ts";

/**
 * The Tuff parser.
 *
 * @purpose Exposes the parser for consumers that build the AST directly.
 */
export { parse } from "./parser/index.ts";

/**
 * The static validation stage.
 *
 * @purpose Exposes the validator so consumers can check names and types without evaluating.
 */
export { validate } from "./validate/index.ts";

/**
 * The Result monad and its branches.
 *
 * @purpose Exposes the error-handling type used across the public API.
 */
export type { ErrResult, OkResult, Result } from "./result.ts";
