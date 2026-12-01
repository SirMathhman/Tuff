/**
 * A fixed-width integer literal's width suffix.
 *
 * @purpose The set of widths a suffixed integer literal (`3U8`, `4I16`) may name; each is a distinct static type and a subtype of plain `Int`.
 */
export const INT_WIDTHS = [
  "U8",
  "U16",
  "U32",
  "U64",
  "I8",
  "I16",
  "I32",
  "I64",
] as const;

/**
 * A single fixed-width integer width name.
 *
 * @purpose One of the {@link INT_WIDTHS}; carried by suffixed literals and match patterns.
 */
export type IntWidth = (typeof INT_WIDTHS)[number];

/**
 * Reports whether a string is one of the fixed-width integer width names.
 *
 * @param name - The text to check.
 * @returns True when `name` is one of the {@link INT_WIDTHS}.
 * @purpose Lets the lexer and parser recognize a width suffix against the shared vocabulary.
 */
export function isIntWidth(name: string): name is IntWidth {
  return (INT_WIDTHS as readonly string[]).includes(name);
}

/**
 * An integer literal node.
 *
 * @purpose Represents a single non-negative integer in the Tuff AST; an optional `width` names a fixed-width type for a suffixed literal.
 */
export interface IntLiteral {
  kind: "int";
  value: number;
  width?: IntWidth;
  position: number;
}

/**
 * A boolean literal node.
 *
 * @purpose Represents `true` or `false`; booleans evaluate to 1 and 0 but cannot be used in arithmetic.
 */
export interface BoolLiteral {
  kind: "bool";
  value: boolean;
  position: number;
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
 * A comparison operator.
 *
 * @purpose The set of operators a {@link Comparison} node can carry; ordering comparisons take integers while equality comparisons also accept booleans.
 */
export type CompOp = "<" | "<=" | ">" | ">=" | "==" | "!=";

/**
 * A comparison operation node.
 *
 * @purpose Compares two sub-expressions of the same type and yields a boolean.
 */
export interface Comparison {
  kind: "comparison";
  op: CompOp;
  left: Expression;
  right: Expression;
  position: number;
}

/**
 * A logical-or operation node.
 *
 * @purpose Combines two boolean sub-expressions with `||`; the left side is evaluated first and the right side only when the left is false.
 */
export interface LogicalOr {
  kind: "logical_or";
  left: Expression;
  right: Expression;
  position: number;
}

/**
 * A logical-and operation node.
 *
 * @purpose Combines two boolean sub-expressions with `&&`; the left side is evaluated first and the right side only when the left is true.
 */
export interface LogicalAnd {
  kind: "logical_and";
  left: Expression;
  right: Expression;
  position: number;
}

/**
 * A unary operation node.
 *
 * @purpose Represents a single sub-expression with an operator applied to it, such as arithmetic negation or logical not.
 */
export interface UnaryOp {
  kind: "unary";
  op: "-" | "!";
  operand: Expression;
  position: number;
}

/**
 * An if-expression node.
 *
 * @purpose Selects one of two branch expressions based on a boolean condition; both branches must share a type. In if-statement form (block branches) the else branch may be absent.
 */
export interface IfExpression {
  kind: "if";
  condition: Expression;
  thenBranch: Expression;
  elseBranch: Expression | null;
  position: number;
}

/**
 * A `while` loop statement.
 *
 * @purpose Repeats its single-statement body while a boolean condition holds; the loop itself produces no value.
 */
export interface WhileStatement {
  kind: "while";
  condition: Expression;
  body: Statement;
  position: number;
}

/**
 * An integer-literal match pattern.
 *
 * @purpose Matches a subject against one specific integer value.
 */
export interface IntMatchPattern {
  kind: "int";
  value: number;
  width?: IntWidth;
  position: number;
}

/**
 * A boolean-literal match pattern.
 *
 * @purpose Matches a subject against `true` or `false`.
 */
export interface BoolMatchPattern {
  kind: "bool";
  value: boolean;
  position: number;
}

/**
 * The `_` wildcard match pattern.
 *
 * @purpose Matches any subject value; makes a match exhaustive on its own.
 */
export interface WildcardMatchPattern {
  kind: "wildcard";
  position: number;
}

/**
 * A pattern in a match case: a literal or the `_` wildcard.
 *
 * @purpose Matches a subject against a concrete value (an integer or boolean literal) or anything at all (`wildcard`).
 */
export type MatchPattern =
  IntMatchPattern | BoolMatchPattern | WildcardMatchPattern;

/**
 * A single arm of a match expression.
 *
 * @purpose Pairs a pattern with the expression that yields the match's value when the pattern matches.
 */
export interface MatchCase {
  pattern: MatchPattern;
  body: Expression;
  position: number;
}

/**
 * A match expression node.
 *
 * @purpose Selects one arm's value by comparing a subject against each pattern in order; the arms must be exhaustive over the subject's type and share a result type.
 */
export interface MatchExpression {
  kind: "match";
  subject: Expression;
  cases: MatchCase[];
  position: number;
}

/**
 * The validator's primitive value-type vocabulary.
 *
 * @purpose The set of non-array types the validator infers: plain `int`, `bool`, and each fixed-width integer width.
 */
export type PrimitiveTuffType =
  "int" | "bool" | "u8" | "u16" | "u32" | "u64" | "i8" | "i16" | "i32" | "i64";

/**
 * The primitive type names Tuff accepts in source.
 *
 * @purpose The single source of truth for the type-name vocabulary, shared by the `is` type list and let annotations so adding a type is one edit here.
 */
export type TypeName = "Int" | "Bool" | IntWidth;

/**
 * Maps each source type name to the validator's inferred-type vocabulary.
 *
 * @purpose Lets the parser validate a type name and the validator resolve it through one shared lookup instead of per-name branches.
 */
export const typeNameToTuffType: Record<TypeName, PrimitiveTuffType> = {
  Int: "int",
  Bool: "bool",
  U8: "u8",
  U16: "u16",
  U32: "u32",
  U64: "u64",
  I8: "i8",
  I16: "i16",
  I32: "i32",
  I64: "i64",
};

/**
 * Reports whether a string is a recognized type name.
 *
 * @param name - The identifier text to check.
 * @returns True when `name` is one of the {@link TypeName}s.
 * @purpose Lets the parser validate type names against the shared vocabulary.
 */
export function isTypeName(name: string): name is TypeName {
  return (Object.keys(typeNameToTuffType) as string[]).includes(name);
}

/**
 * Joins a qualified path into its table key.
 *
 * @param path - The namespace path, outermost first: `A::B::c` carries `["A", "B", "c"]`.
 * @returns The joined key (`A::B::c`) used by the namespace, struct, and environment tables.
 * @purpose Gives every site that derives a qualified key one spelling so lookups never drift apart.
 */
export function joinPath(path: string[]): string {
  return path.join("::");
}

/**
 * An array type annotation.
 *
 * @purpose Names the element type and declared length of an array in a let annotation (`[Int; 3]`), so the length becomes part of the binding's static type.
 */
export interface ArrayAnnotation {
  element: TypeName;
  length: number;
}

/**
 * A struct type annotation.
 *
 * @purpose Names a user-defined struct in an annotation (`let pt : Point`, `origin : Point`); the name resolves against the struct table during validation.
 */
export interface StructAnnotation {
  kind: "struct";
  name: string;
  /** The struct's namespace path, outermost first; `Foo::Point` carries `["Foo"]`. */
  path?: string[];
  position: number;
}

/**
 * A type annotation on a let statement or struct field.
 *
 * @purpose Either a named primitive, an array shape, or a named struct; the initializer must match it exactly.
 */
export type TypeAnnotation = TypeName | ArrayAnnotation | StructAnnotation;

/**
 * A single named type in a type-check list.
 *
 * @purpose Pairs a type name (a primitive or a struct) with its source position so validation can report an unknown name precisely.
 */
export interface TypeNameRef {
  name: string;
  position: number;
}

/**
 * A type-check expression node.
 *
 * @purpose Tests whether an expression's static type is any of a list of named types (`expr is Int`, `expr is Bool | Int`, `pt is Point`) and yields a boolean; the check is resolved during validation into `resolved`, so evaluation only reads that flag.
 */
export interface TypeCheck {
  kind: "type_check";
  operand: Expression;
  /** Named types being checked: primitive type names plus any struct names in scope. */
  typeNames: TypeNameRef[];
  position: number;
  resolved: boolean;
}

/**
 * An array literal node.
 *
 * @purpose Represents `[e1, e2, ...]`; all elements must share a single static type, which becomes the array's element type.
 */
export interface ArrayLiteral {
  kind: "array_literal";
  elements: Expression[];
  position: number;
}

/**
 * An array-indexing expression node.
 *
 * @purpose Reads one element from an array (`target[index]`); the target must be an array and the index an integer, yielding the array's element type.
 */
export interface IndexExpression {
  kind: "index";
  target: Expression;
  index: Expression;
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
  /** True when the reference names a top-level binding via `global.this.name`, ignoring any inner shadowing. */
  global?: boolean;
  position: number;
}

/**
 * A qualified reference to a namespace member.
 *
 * @purpose Represents `A::b` (or `A::B::c`), naming a function, struct, or constant declared inside the namespace chain; the validator resolves the path against the namespace tree and the evaluator reads the member from its registered environment.
 */
export interface QualifiedRef {
  kind: "qualified";
  /** The namespace path, outermost first: `A::B::c` carries `["A", "B", "c"]`. */
  path: string[];
  position: number;
}

/**
 * A bare `this` expression.
 *
 * @purpose Evaluates to a snapshot of the variable bindings in scope at that point; a snapshot is read back by name through field access (`this.x` still desugars to a plain variable reference, so only the bare form produces a snapshot). With `global` set, the snapshot captures only the top-level bindings. With `fnName` set (`NAME.this`), the snapshot captures the currently-executing frame of the named function instead of the current scope.
 */
export interface ScopeExpression {
  kind: "scope";
  /** True when the snapshot captures only the top-level bindings (`global.this`). */
  global?: boolean;
  /** The named function whose running frame is snapshotted (`NAME.this`). */
  fnName?: string;
  /** The named object whose fields are snapshotted (`Name::this`); valid only inside that object's own methods. */
  objectName?: string;
  position: number;
}

/**
 * A `let` binding statement.
 *
 * @purpose Binds a name to the value of an initializer expression; `mutable` bindings may later be reassigned, and an optional `annotation` names the expected type for the initializer to match.
 */
export interface LetStatement {
  kind: "let";
  name: string;
  mutable: boolean;
  annotation: TypeAnnotation | null;
  initializer: Expression;
  position: number;
}

/**
 * An assignment expression.
 *
 * @purpose Rebinds an existing mutable variable to the value of an expression.
 */
export interface AssignExpression {
  kind: "assign";
  target: VarRef;
  value: Expression;
  position: number;
}

/**
 * A field-assignment statement.
 *
 * @purpose Writes one field of a struct value (`pt.x = 1`, `o.inner.v = 2`); the target is a chain of field accesses ending at a mutable field, and the value must match that field's declared type.
 */
export interface FieldAssign {
  kind: "field_assign";
  target: Expression;
  field: string;
  value: Expression;
  position: number;
}

/**
 * An index-assignment statement.
 *
 * @purpose Writes one element of an array value (`x[0] = 1`, `o.arr[1] = 2`); the target is the array-holding expression and the index names the slot to write, and the value must match the array's element type.
 */
export interface IndexAssign {
  kind: "index_assign";
  target: Expression;
  index: Expression;
  value: Expression;
  position: number;
}

/**
 * A named parameter of a function definition.
 *
 * @purpose Pairs a parameter name with its required type annotation so calls can be checked argument-by-argument.
 */
export interface FunctionParam {
  name: string;
  type: TypeName;
  position: number;
}

/**
 * A function name used as a return type (`fn Stub() : Stub => ...`, `fn increment() : Counter => ...`).
 *
 * @purpose Names the scope-snapshot value the function returns — the snapshot of the named function's frame, produced by a bare `this` when the names match or by `NAME.this` otherwise — so the return check compares against that shape instead of a primitive type name.
 */
export interface SelfReturnAnnotation {
  kind: "self";
  name: string;
  position: number;
}

/**
 * A function definition statement.
 *
 * @purpose Binds a name to a function with typed parameters and an expression body; the body captures the environment it is defined in, and the declared return type constrains the body's inferred type.
 */
export interface FunctionDef {
  kind: "fn";
  name: string;
  params: FunctionParam[];
  /** Null when the annotation is omitted and the return type is inferred from the body. */
  returnType: TypeName | SelfReturnAnnotation | null;
  body: Expression;
  position: number;
}

/**
 * A statement in a program body.
 *
 * @purpose The union of statement kinds that may appear at the top level or inside a block; a block with no trailing expression and an if-expression act as statements.
 */
export type Statement =
  | LetStatement
  | AssignExpression
  | FieldAssign
  | IndexAssign
  | Block
  | IfExpression
  | WhileStatement
  | FunctionDef
  | StructDef
  | NamespaceDef
  | ObjectDef;

/**
 * A `{ }`-delimited block of statements.
 *
 * @purpose Groups statements and a final expression; the block's value is the final expression, or the last statement's value when there is none.
 */
export interface Block {
  kind: "block";
  statements: Statement[];
  tail: Expression | null;
  position: number;
}

/**
 * A node in the Tuff abstract syntax tree.
 *
 * @purpose The union of all expression node types the parser can produce.
 */
/**
 * A function call expression.
 *
 * @purpose Invokes a function with one argument per parameter; the callee may be a bare name or any postfix result (a field read, index, or prior call), so `f().g()` chains a call onto another call's value.
 */
export interface FunctionCall {
  kind: "call";
  callee: Expression;
  args: Expression[];
  position: number;
}

/**
 * A named field of a struct definition.
 *
 * @purpose Pairs a field name with its required type annotation so literals can be checked field-by-field; `mutable` fields may later be written through a {@link FieldAssign}.
 */
export interface StructField {
  name: string;
  type: TypeAnnotation;
  mutable: boolean;
  position: number;
}

/**
 * A struct definition statement.
 *
 * @purpose Declares a named struct with typed fields; the name lives in its own namespace and may be used in annotations, literals, and `is` checks.
 */
export interface StructDef {
  kind: "struct";
  name: string;
  fields: StructField[];
  position: number;
}

/**
 * A namespace definition statement.
 *
 * @purpose Groups declarations under a qualified name so their members are reachable as `Name.member`; a namespace may contain function definitions, struct definitions, and constant `let` bindings (literal initializers), and may nest further namespaces. The name is registered in the enclosing scope's namespace table, not the variable table.
 */
export interface NamespaceDef {
  kind: "namespace";
  name: string;
  statements: Statement[];
  position: number;
}

/**
 * An object definition statement.
 *
 * @purpose Declares a singleton with mutable state and methods: its body is a block of statements (lets, nested fns, calls) that runs once at declaration, and its `let` members become the object's shared fields while its `fn` members become callable methods reachable as `Name::member`. A method's return annotation may name the object itself, and `Name::this` inside a method snapshots the object's current fields.
 */
export interface ObjectDef {
  kind: "object";
  name: string;
  statements: Statement[];
  /** The body's trailing expression, run once at declaration like a block's tail. */
  tail: Expression | null;
  position: number;
}

/**
 * A named field of a struct literal.
 *
 * @purpose Pairs a field name with its value expression so validation can check it against the struct definition.
 */
export interface StructLiteralField {
  name: string;
  value: Expression;
  position: number;
}

/**
 * A struct literal expression.
 *
 * @purpose Builds a value of a named struct (`Point { x : 3, y : 4 }`); every field must appear exactly once, in any order.
 */
export interface StructLiteral {
  kind: "struct_literal";
  name: string;
  /** The struct's namespace path, outermost first; `Foo::Point` carries `["Foo", "Point"]`. */
  path?: string[];
  fields: StructLiteralField[];
  position: number;
}

/**
 * A field-access expression.
 *
 * @purpose Reads one field from a struct value (`pt.x`); the target must be a struct and the field must exist on it, yielding the field's type.
 */
export interface FieldAccess {
  kind: "field";
  target: Expression;
  field: string;
  position: number;
}

/**
 * A member-access expression on an object value.
 *
 * @purpose Reads one member of an object (`MySingleton::counter`, `MySingleton::addOnce`) or chains onto a returned object (`MySingleton::addOnce()::counter`); the target must evaluate to the named object, and the member is a field or method of it.
 */
export interface MemberAccess {
  kind: "member";
  target: Expression;
  member: string;
  position: number;
}

/**
 * An expression in Tuff source.
 *
 * @purpose The union of value-producing constructs the parser can build; every member carries its source position for diagnostics.
 */
export type Expression =
  | IntLiteral
  | BoolLiteral
  | BinaryOp
  | Comparison
  | LogicalOr
  | LogicalAnd
  | UnaryOp
  | IfExpression
  | MatchExpression
  | TypeCheck
  | VarRef
  | QualifiedRef
  | ScopeExpression
  | ArrayLiteral
  | IndexExpression
  | FunctionCall
  | StructLiteral
  | FieldAccess
  | MemberAccess
  | Block
  | AssignExpression;

/**
 * A parsed Tuff program: statements followed by an optional trailing expression.
 *
 * @purpose The top-level shape of Tuff source; the program's value is the trailing expression, or the last statement's value when there is none.
 */
export interface Program {
  statements: Statement[];
  tail: Expression | null;
}
