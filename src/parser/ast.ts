import type { SourceSpan } from "../diagnostic/diagnostic.ts";
import type { BaseTypeName, NumericTypeName } from "../type-names.ts";

/** Fields shared by every AST node. */
export interface NodeBase {
  /** The source range the node was parsed from. */
  span: SourceSpan;
}

/** An AST node representing a numeric literal. */
export interface LiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "literal";
  /** The numeric value. */
  value: number;
  /** The suffixed numeric type name written directly after the digits, if any. */
  suffix?: NumericTypeName;
  /** Whether the literal was written in float form: with a fractional part, or with a float-width suffix. */
  isFloat?: boolean;
}

/** An AST node representing a boolean literal. */
export interface BooleanLiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "booleanLiteral";
  /** The boolean value. */
  value: boolean;
}

/** An AST node representing a character literal, such as 'a' or '\n'. */
export interface CharLiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "charLiteral";
  /** The Unicode code point of the written character. */
  value: number;
}

/** An AST node representing a string literal, such as "hello". */
export interface StringLiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "stringLiteral";
  /** The decoded text of the written string. */
  value: string;
}

/** An AST node representing a unary operation: negation or logical not. */
export interface UnaryNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "unary";
  /** The unary operator: '-' negates a number, '!' negates a bool. */
  operator: "-" | "!";
  /** The operand. */
  operand: AstNode;
}

/** The arithmetic operators. */
export type ArithmeticOperator = "+" | "-" | "*" | "/" | "%";

/** The comparison operators. */
export type ComparisonOperator = "==" | "!=" | "<" | "<=" | ">" | ">=";

/** The logical operators, which combine or short-circuit two bool operands. */
export type LogicalOperator = "&&" | "||";

/** An AST node representing a binary operation. */
export interface BinaryNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "binary";
  /** The binary operator. */
  operator: ArithmeticOperator | ComparisonOperator | LogicalOperator;
  /** The left operand. */
  left: AstNode;
  /** The right operand. */
  right: AstNode;
}

/** The length written inside an array annotation '[element; length]'. */
export interface ArrayShape {
  /** The element count the annotation declares; always positive. */
  length: number;
  /** The element is an immutable string handle written '*Str'; a scalar base name otherwise. */
  handle?: boolean;
}

/** The parameter and result annotations of a function type '(T, U) => R'. */
export interface FunctionTypeAnnotation {
  /** The parameter type annotations, in written order; empty for a zero-parameter '()'. */
  params: DeclarationAnnotation[];
  /** The result type annotation written after '=>'. */
  ret: DeclarationAnnotation;
}

/** A condition written after an integer type, such as '!= 0'. */
export interface Refinement extends NodeBase {
  /** The comparison. */
  operator: ComparisonOperator;
  /** The constant compared against. */
  value: number;
}

/** An explicit declaration annotation written after ':': pointer levels then a base or struct name, an array shape, a tuple, or a function type. */
export interface DeclarationAnnotation {
  /** The conditions on the annotation's base name or array element, all of which hold, joined by '&'. */
  refinements?: Refinement[] | undefined;
  /** The pointer levels written before the base name, outermost first. Empty for arrays, tuples, and function types. */
  pointers: TypePointerLevel[];
  /** The base type name or a declared struct name; for an array annotation, the element type name; empty for a tuple or function annotation. */
  name: string;
  /** The type arguments written between the name and any condition, as in 'Pair<I32>', or
   * undefined when none were written. Only a generic type alias declares type parameters. */
  typeArgs?: string[] | undefined;
  /** The array length when the annotation is written '[name; length]', undefined otherwise. */
  array?: ArrayShape;
  /** The element annotation when the annotation is written '*[element]' or '*mut [element]', undefined otherwise. */
  slice?: DeclarationAnnotation;
  /** The element annotations when the annotation is written '(T, U)', undefined otherwise; at least two entries. */
  tuple?: DeclarationAnnotation[];
  /** The parameter and result annotations when the annotation is written '(T) => R', undefined otherwise. */
  fn?: FunctionTypeAnnotation;
  /** The code-point count written as '[N]' right after a '*Str' handle, as in '*Str[4]', or
   * undefined when no length was written. Only a variable binding enforces it. */
  strLength?: number | undefined;
}

/** One field of a struct declaration: a name, optional mutability, and a demanded type. */
export interface StructFieldNode extends NodeBase {
  /** The discriminant tag for this field shape. */
  kind: "structField";
  /** The field name. */
  name: string;
  /** Whether writes to this field require 'mut' on both the definition and the variable. */
  mutable: boolean;
  /** The field's declared type written after ':'. */
  annotation: DeclarationAnnotation;
}

/** An AST node declaring a named struct with its fields. */
export interface StructDeclNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "structDecl";
  /** The struct's name, usable as an annotation and literal prefix. */
  name: string;
  /** The type parameters written between the struct's name and '{', as in
   * 'struct Pair<T> { mut x : T }', or undefined when the struct declares
   * none. Field annotations name them; every instantiation writes one type
   * argument per parameter. */
  typeParams?: string[];
  /** The declared fields, in written order. */
  fields: StructFieldNode[];
}

/** An AST node declaring a named type alias: the annotation it names, written
 * after '='. */
export interface TypeAliasDeclNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "typeAlias";
  /** The alias's name, usable in every annotation position its target's own
   * names are. */
  name: string;
  /** The type parameters written between the alias's name and '=', as in
   * 'type Pair<T> = (T, T);', or undefined when the alias declares none. The
   * target annotation names them; every use instantiates them by writing one
   * type argument per parameter. */
  typeParams?: string[];
  /** The annotation the alias names. */
  annotation: DeclarationAnnotation;
}

/** One 'name: value' entry written inside a struct literal. */
export interface StructLiteralEntry extends NodeBase {
  /** The discriminant tag for this entry shape. */
  kind: "structLiteralEntry";
  /** The field name the entry assigns. */
  name: string;
  /** The value assigned to the field. */
  value: AstNode;
}

/** An AST node constructing one struct value: 'Name { field: value, ... }'. */
export interface StructLiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "structLiteral";
  /** The struct name being constructed. */
  name: string;
  /** The type arguments written between the name and '{', as in
   * 'Pair<I32> { ... }', or undefined when none were written. Every
   * instantiation of a generic struct names them; the checker rejects a bare
   * use of a generic struct. */
  typeArgs?: string[];
  /** The written entries, in written order. */
  entries: StructLiteralEntry[];
}

/** An AST node reading one field of a struct value. */
export interface FieldAccessNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "fieldAccess";
  /** The expression naming the struct to read from. */
  target: AstNode;
  /** The field name to read. */
  field: string;
}

/** An AST node writing one field of a struct value (pt.x = value). */
export interface FieldAssignNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "fieldAssign";
  /** The field place to write. */
  target: FieldAccessNode;
  /** The value to store. */
  value: AstNode;
}

/** An AST node representing a variable declaration. */
export interface VariableDeclNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "variableDecl";
  /** The variable name. */
  name: string;
  /** Whether the variable is mutable. */
  mutable: boolean;
  /** The explicit type annotation after ':', if written. */
  annotation?: DeclarationAnnotation;
  /** The initializer expression. */
  init: AstNode;
}

/** An AST node representing a variable assignment. */
export interface AssignNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "assign";
  /** The variable name to assign to. */
  name: string;
  /** The value to assign. */
  value: AstNode;
}

/** An AST node representing compound assignment (x += value, *p += value, xs[i] += value, pt.x += value, t.0 += value, etc.). */
export interface CompoundAssignNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "compoundAssign";
  /** The place to update. */
  target: VariableRefNode | DerefNode | IndexNode | FieldAccessNode | TupleAccessNode;
  /** The compound assignment operator. */
  operator: ArithmeticOperator;
  /** The value to combine and assign. */
  value: AstNode;
}

/** An AST node reading one element of an array by index. */
export interface IndexNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "index";
  /** The expression naming the array to read from. */
  target: AstNode;
  /** The expression producing the position to read. */
  index: AstNode;
}

/** An AST node writing one element of an array by index (xs[i] = value). */
export interface IndexAssignNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "indexAssign";
  /** The indexed place to write. */
  target: IndexNode;
  /** The value to store. */
  value: AstNode;
}

/** An AST node representing an array literal '[a, b, c]' with at least one element. */
export interface ArrayLiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "arrayLiteral";
  /** The elements, in written order. */
  elements: AstNode[];
}

/** An AST node representing a tuple literal '(a, b)' with at least two elements. */
export interface TupleLiteralNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "tupleLiteral";
  /** The elements, in written order; at least two. */
  elements: AstNode[];
}

/** An AST node reading one element of a tuple value by a directly written index. */
export interface TupleAccessNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "tupleAccess";
  /** The expression naming the tuple to read from. */
  target: AstNode;
  /** The element index written directly after '.', always a non-negative integer. */
  index: number;
}

/** An AST node writing one element of a tuple value (t.0 = value). */
export interface TupleAssignNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "tupleAssign";
  /** The element place to write. */
  target: TupleAccessNode;
  /** The value to store. */
  value: AstNode;
}

/** An AST node representing dereference assignment (*x = value, **x = value). */
export interface DerefAssignNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "derefAssign";
  /** The dereference expression naming the slot to write. */
  target: DerefNode;
  /** The value to assign. */
  value: AstNode;
}

/** An AST node representing a variable reference. */
export interface VariableRefNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "variableRef";
  /** The variable name. */
  name: string;
}

/** An AST node representing taking a reference to a variable. */
export interface RefNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "ref";
  /** Whether this is a mutable reference. */
  mutable: boolean;
  /** The variable name being referenced. */
  name: string;
}

/** An AST node representing dereferencing a reference. */
export interface DerefNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "deref";
  /** The expression that evaluates to a reference. */
  operand: AstNode;
}

/**
 * An AST node representing an if construct. With an 'else' branch it takes the
 * type of its branches; without one it has no value.
 */
export interface IfNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "if";
  /** The condition expression. */
  condition: AstNode;
  /** The branch to run if the condition is true. */
  consequent: StatementNode;
  /** The branch to run if the condition is false. Undefined when there is no 'else'. */
  alternate?: StatementNode;
}

/** An AST node representing a while loop statement. Produces no value. */
export interface WhileNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "while";
  /** The condition expression. Must be a boolean. */
  condition: AstNode;
  /** The body statement executed on each iteration. */
  body: StatementNode;
}

/** An AST node representing a 'for' loop over an array or slice. Produces no value. */
export interface ForNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "for";
  /** The loop variable's name, bound to each element in the body. */
  name: string;
  /** The array or slice expression iterated over. */
  target: AstNode;
  /** The body statement executed for each element. */
  body: StatementNode;
}

/** An AST node representing a 'break' statement. Produces no value. */
export interface BreakNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "break";
}

/** An AST node representing a 'continue' statement. Produces no value. */
export interface ContinueNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "continue";
}

/** A pattern in a match arm that matches a literal value. */
export interface LiteralPatternNode {
  /** The discriminant tag for this pattern type. */
  kind: "literalPattern";
  /** The literal value the pattern matches: a number, a boolean, or — when isChar is set — the character's code point. */
  value: number | boolean;
  /** Whether the pattern was written as a character literal, such as 'a'. */
  isChar?: boolean | undefined;
}

/** A pattern in a match arm that matches any value. */
export interface WildcardPatternNode {
  /** The discriminant tag for this pattern type. */
  kind: "wildcardPattern";
}

/** A pattern in a match arm: a literal value or the '_' wildcard. */
export type PatternNode = LiteralPatternNode | WildcardPatternNode;

/** An AST node representing one arm of a match expression. */
export interface MatchArmNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "matchArm";
  /** The pattern the scrutinee is tested against. */
  pattern: PatternNode;
  /** The value produced when the pattern matches. */
  body: AstNode;
}

/** An AST node representing a match expression. */
export interface MatchNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "match";
  /** The expression whose value is matched against the arms. */
  scrutinee: AstNode;
  /** The arms tried in order until one matches. */
  arms: MatchArmNode[];
}

/** One pointer level of a type name written after 'is'. */
export interface TypePointerLevel {
  /** Whether the level is written '*mut' rather than '*'. */
  mutable: boolean;
  /** The lifetime name tagging the level, as in '*name I32'; undefined when untagged. */
  lifetime?: string;
}

/**
 * Tests whether an expression names storage: a variable or a dereference. The
 * evaluator, the emitter and the checker all decide places through this one test.
 * @param node - The expression.
 * @returns True for a variable reference or a dereference.
 */
export function isPlaceNode(node: AstNode): boolean {
  return node.kind === "variableRef" || node.kind === "deref";
}

/** A literal type '100U8' written in a type position: the value it demands and where it was written. */
export interface LiteralType {
  /** The single value every inhabitant of the literal type has. */
  value: number;
  /** The source span of the written literal. */
  span: SourceSpan;
}

/** An AST node testing whether its operand has a named type. */
export interface IsTypeNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "isType";
  /** The expression being tested. */
  operand: AstNode;
  /** The pointer levels written before the base name, outermost first. Empty for arrays. */
  pointers: TypePointerLevel[];
  /** The base type name; for an array or slice test, the element type name. */
  name: BaseTypeName;
  /** The array length when the test is written 'is [name; length]', undefined otherwise. */
  array?: ArrayShape;
  /** Whether the test is written 'is *[name]', testing a slice of the named element type. */
  slice?: boolean;
  /** Whether the element is an immutable string handle written '*Str'; a slice test only. */
  handle?: boolean;
  /** The literal type test 'is 100U8' written against 'name'; undefined for a plain width test. */
  literal?: LiteralType;
}

/** One parameter of a function declaration: a name with its demanded type. */
export interface FunctionParameter {
  /** The discriminant tag for this parameter shape. */
  kind: "parameter";
  /** The parameter's name, visible inside the body. */
  name: string;
  /** The annotated type written after ':'. */
  annotation: DeclarationAnnotation;
}

/** An AST node declaring a named function with an expression body. */
export interface FunctionDeclNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "functionDecl";
  /** The function's name, callable as 'name(args)'. */
  name: string;
  /** The type parameters written between the name and '(', or undefined when
   * the function is not generic. */
  typeParams?: string[];
  /** The declared parameters, in order. */
  params: FunctionParameter[];
  /** The declared return type written after ')', or undefined when omitted. */
  ret: DeclarationAnnotation | undefined;
  /** The body expression after '=>'. */
  body: AstNode;
}

/** An AST node representing an anonymous function: '(params) [: ret] => body'.
 * The parameter list parses exactly as a named function's; the body captures
 * surrounding names by value, read-only. */
export interface LambdaNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "lambda";
  /** The declared parameters, in order. */
  params: FunctionParameter[];
  /** The declared return type written after ')', or undefined when omitted. */
  ret: DeclarationAnnotation | undefined;
  /** The body expression after '=>'; a braced block works because a block is
   * an expression. */
  body: AstNode;
}

/** An AST node calling a declared function by name. */
export interface CallNode extends NodeBase {
  /** The discriminant tag for this node type. */
  kind: "call";
  /** The called function's name. */
  callee: string;
  /** The type arguments written between the name and '(' of a generic call,
   * or undefined when none were written. */
  typeArgs?: string[];
  /** The argument expressions, in order. */
  args: AstNode[];
}

/** A statement sequence that may end in a value. */
export interface Sequence extends NodeBase {
  /** The statements in order, including the tail expression if there is one. */
  body: StatementNode[];
  /** Whether the last statement is not followed by ';' and so is the result. */
  hasTail: boolean;
}

/** An AST node representing a block of statements. */
export interface BlockNode extends Sequence {
  /** The discriminant tag for this node type. */
  kind: "block";
}

/** An AST node representing a whole program. */
export interface ProgramNode extends Sequence {
  /** The discriminant tag for this node type. */
  kind: "program";
}

/** An expression node — the subset of AST nodes that parseExpression can return. */
export type ExpressionNode =
  | LiteralNode
  | BooleanLiteralNode
  | CharLiteralNode
  | StringLiteralNode
  | UnaryNode
  | BinaryNode
  | VariableRefNode
  | RefNode
  | DerefNode
  | IndexNode
  | ArrayLiteralNode
  | TupleLiteralNode
  | TupleAccessNode
  | StructLiteralNode
  | FieldAccessNode
  | IfNode
  | MatchNode
  | IsTypeNode
  | CallNode
  | LambdaNode;

/** A statement in the AST. */
export type StatementNode =
  | VariableDeclNode
  | FunctionDeclNode
  | StructDeclNode
  | TypeAliasDeclNode
  | AssignNode
  | CompoundAssignNode
  | DerefAssignNode
  | IndexAssignNode
  | FieldAssignNode
  | TupleAssignNode
  | ExpressionNode
  | BlockNode
  | WhileNode
  | ForNode
  | BreakNode
  | ContinueNode;

/** A node that can appear in expression position. */
export type AstNode = ExpressionNode | BlockNode;
