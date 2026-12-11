/** A Tuff statement: a let binding, a function or struct declaration, a type alias, a namespace, an object declaration, an expression statement, a block, or a while loop. */
export type Statement =
  | LetStatement
  | FunctionDeclaration
  | StructDeclaration
  | TypeAliasDeclaration
  | NamespaceDeclaration
  | ObjectDeclaration
  | ExpressionStatement
  | BlockStatement
  | WhileStatement;

/** A plain type: a name, an array type, a reference type, a struct type, a literal type, a length-pinned string, a global reference, or a union. */
export type BaseType =
  | TypeName
  | ArrayType
  | MutRefType
  | SharedRefType
  | StructType
  | LiteralType
  | PinnedStringType
  | GlobalRefType
  | UnionType;

/** A function type: zero or more parameter types and a return type. Function types do not nest: a function type's parameters and its return are plain types. */
export interface FnType {
  kind: "fnType";
  params: BaseType[];
  returnType: BaseType;
}

/** A function parameter: a name and its annotated type. */
export interface Parameter {
  name: string;
  type: BaseType | FnType;
}

/** A function declaration: a name, its type parameters, annotated parameters, an optional return type, an expression body, and whether it is an output binding. */
export interface FunctionDeclaration {
  kind: "fn";
  name: string;
  /**
   * The segments of the namespace enclosing the declaration — the path
   * its qualified name carries before its own — and empty for a
   * declaration no namespace encloses. The parser stamps the enclosing
   * namespace's path where a body's declarations join their names, so
   * qualifiedness reads from the field, never from the name's shape.
   */
  namespacePath: string[];
  /**
   * The type parameters written between the name and the parameter
   * list — `fn pass<T>` declares one, T. A type parameter's name is a
   * type inside the declaration's parameter and return annotations,
   * and every call instantiates the parameters: from the call's
   * explicit type arguments, or inferred from the arguments when the
   * call carries none. The parser produces the list — possibly empty —
   * and no other stage writes it.
   */
  typeParams: string[];
  params: Parameter[];
  /**
   * The return type annotation, or undefined when the declaration omitted
   * it: the checker then infers a type from the body when it can, and
   * leaves the declaration unchecked when it cannot.
   */
  returnType: BaseType | FnType | undefined;
  body: Expression;
  /**
   * Whether the declaration was marked `out`. In a function body's
   * statement list — the one position that admits the keyword there — an
   * out function becomes a member of the record the function returns, a
   * callable member. Inside a namespace body, `out fn` marks the function
   * exported from the namespace: one declared without it stays private to
   * the namespace's body. Everywhere else `out` is a plain identifier.
   */
  out: boolean;
  /**
   * The declarations a function nested beyond the program's top level
   * sees through `this`: the let and fn names in the scope stack at the
   * declaration point, host bindings excluded. The parser stamps
   * undefined; the checker stamps the list for a function whose
   * declaration point is nested (the scope stack deeper than one), and
   * the emitter builds the function's own scope view from it. A
   * top-level function's view is the program's view, already identical
   * to the chain, so its list stays undefined.
   */
  viewNames: string[] | undefined;
}

/** A struct declaration: a name, its type parameters, and its field declarations. Struct names are program-wide and hoisted, like function names. */
export interface StructDeclaration {
  kind: "struct";
  name: string;
  /**
   * The segments of the namespace enclosing the declaration — the path
   * its qualified name carries before its own — and empty for a
   * declaration no namespace encloses. The parser stamps the enclosing
   * namespace's path where a body's declarations join their names, so
   * qualifiedness reads from the field, never from the name's shape.
   */
  namespacePath: string[];
  /**
   * The type parameters written between the name and the field list —
   * `struct Box<T>` declares one, T. A type parameter's name is a type
   * inside the declaration's field annotations, and every literal
   * instantiates the parameters: from the literal's explicit type
   * arguments, or inferred from the field initializers when the literal
   * carries none. The parser produces the list — possibly empty — and no
   * other stage writes it.
   */
  typeParams: string[];
  fields: StructField[];
  /**
   * Whether the declaration was marked `out` inside a namespace body: an
   * out struct is exported from the namespace, reachable as its qualified
   * name from anywhere; a struct declared without it stays private to the
   * namespace's body. A top-level struct carries false — no namespace
   * encloses it, so nothing hides it.
   */
  out: boolean;
}

/** A struct field declaration: a name, its annotated type, and whether it is declared mut. */
export interface StructField {
  name: string;
  type: BaseType | FnType;
  /** Whether the field is declared with `mut`, making it assignable through a struct value. */
  mutable: boolean;
}

/** A type alias declaration: a name and the type it stands for. Like struct names, alias names are program-wide and hoisted; a resolution pass substitutes every use with the target before checking, so the declaration contributes no value. */
export interface TypeAliasDeclaration {
  kind: "typeAlias";
  name: string;
  /**
   * The segments of the namespace enclosing the declaration — the path
   * its qualified name carries before its own — and empty for a
   * declaration no namespace encloses. The parser stamps the enclosing
   * namespace's path where a body's declarations join their names, so
   * qualifiedness reads from the field, never from the name's shape.
   */
  namespacePath: string[];
  /**
   * The type parameter names the declaration lists — `Option<T>` carries
   * one — and empty when it lists none. The parser reads the list between
   * the name and the equals; the resolution pass substitutes a use's type
   * arguments for the names when it resolves the target.
   */
  typeParams: string[];
  target: BaseType | FnType;
  /**
   * Whether the declaration was marked `out` inside a namespace body: an
   * out alias is exported from the namespace, its qualified name usable
   * from anywhere; an alias declared without it stays private to the
   * namespace's body. A top-level alias carries false.
   */
  out: boolean;
}

/**
 * A namespace declaration: a name and the declarations its body holds —
 * struct, type alias, fn, and nested namespace declarations, and no let
 * or expression statement. A namespace is a program-level declaration:
 * the parser admits it at the program's top level, and a namespace body
 * admits it for nesting. Every declaration the body holds carries a
 * qualified name — the namespace's path joined to its own — so a struct
 * is written `Name::Struct`, an alias `Name::Alias`, and a fn is called
 * `Name::fn`; the bare name resolves to nothing. The name field holds the
 * namespace's full path from the root, and the declaration contributes no
 * value and registers nothing at runtime.
 */
export interface NamespaceDeclaration {
  kind: "namespace";
  /** The namespace's full path from the root — `Foo` or `Foo::Bar`. */
  name: string;
  /** The declarations the body holds, each carrying its qualified name. */
  declarations: Statement[];
}

/** A let binding: a name, an optional initializer, an optional type annotation, whether the binding is mutable, and whether it is an output binding. */
export interface LetStatement {
  kind: "let";
  name: string;
  /**
   * The initializer expression, or undefined for a declaration written
   * without one: a let without an initializer must state its type — the
   * parser rejects the unannotated form — and starts without a value;
   * its first assignment initializes it, the checker rejects every read
   * before that, and further assignments follow the mut rule.
   */
  init: Expression | undefined;
  mutable: boolean;
  /** The annotation from `let x : T = ...`, or undefined when the binding is unannotated. */
  type: BaseType | FnType | undefined;
  /**
   * Whether the binding was declared `out let` in a function body's
   * statement list: an out binding becomes a member of the record the
   * function returns. Only that statement list admits the keyword;
   * everywhere else `out` is a plain identifier.
   */
  out: boolean;
}

/**
 * An object declaration: `object Name { declarations }` — the singleton,
 * a Kotlin-style companion object. The name binds to the object's
 * record: one lazy getter per out binding in the body, in declaration
 * order, under the raw names — the record shape a fn body's out
 * bindings produce. The body runs once, on the name's first use, and
 * the record it produces is cached; every later use reuses the one
 * instance, and the name is not callable — there is always one. The
 * body holds the declarations a function body's statement list holds,
 * out included: an out let or out fn is a record member, and the rest
 * are the object's private declarations its members closure-read, like
 * an out fn member closure-reads a fn body's lets. Inside a namespace
 * body the declaration joins the qualified names like every other
 * declaration, and `out` marks it exported.
 */
export interface ObjectDeclaration {
  kind: "object";
  name: string;
  /**
   * The segments of the namespace enclosing the declaration — the path
   * its qualified name carries before its own — and empty for a
   * declaration no namespace encloses. The parser stamps the enclosing
   * namespace's path where a body's declarations join their names, so
   * qualifiedness reads from the field, never from the name's shape.
   */
  namespacePath: string[];
  /**
   * Whether the declaration was marked `out` inside a namespace body: an
   * out object is exported from the namespace, reachable as its qualified
   * name from anywhere; an object declared without it stays private to
   * the namespace's body. A top-level object carries false — no namespace
   * encloses it, so nothing hides it.
   */
  out: boolean;
  /** The declarations the body holds, checked in the object's own scope. */
  declarations: Statement[];
}

/** An expression statement; its value is discarded unless it is the final statement of a program or block. */
export interface ExpressionStatement {
  kind: "expr";
  expression: Expression;
}

/** A block statement: nested statements whose value is discarded. */
export interface BlockStatement {
  kind: "block";
  statements: Statement[];
}

/** A while loop: a condition and a single body statement; its value is discarded. */
export interface WhileStatement {
  kind: "while";
  condition: Expression;
  body: Statement;
}

/** Any Tuff expression. */
export type Expression =
  | NumberLiteral
  | BooleanLiteral
  | CharacterLiteral
  | StringLiteral
  | Identifier
  | BlockExpression
  | BorrowExpression
  | DerefExpression
  | UnaryExpression
  | BinaryExpression
  | AssignExpression
  | CallExpression
  | MemberExpression
  | IndexExpression
  | ArrayLiteral
  | StructLiteral
  | IfExpression
  | MatchExpression
  | IsExpression
  | NamedViewExpression;

/** A numeric literal: the text is the plain number; the tag records the validated type suffix, the generic Int for a plain integer, or undefined for a float. */
export interface NumberLiteral {
  kind: "number";
  text: string;
  tag: Tag | undefined;
}

/** A true or false literal. */
export interface BooleanLiteral {
  kind: "boolean";
  text: string;
}

/** A character literal; its value is the character's code point. */
export interface CharacterLiteral {
  kind: "character";
  char: string;
}

/** A string literal; its text is the string's characters, unescaped at lex time. */
export interface StringLiteral {
  kind: "string";
  text: string;
}

/** A name: a let-declared variable or a runtime-provided name. */
export interface Identifier {
  kind: "identifier";
  name: string;
  /**
   * Whether this identifier is the parser's desugar of `global.this`:
   * the explicit reference to the program's global scope view. It rides
   * a name-"this" identifier so every check that special-cases the view
   * sees it, and the flag distinguishes it from bare `this` at
   * emission, where a function nested beyond the top level shadows the
   * program's view name. Bare `this` and every other identifier leave
   * it undefined.
   */
  global?: boolean;
}

/**
 * `X.this`: inside an out fn member of X, the record X's body declares
 * out bindings for — the record the member belongs to. Everywhere
 * else, the view bare `this` reads inside the body of the function
 * named X — the program's view for a top-level function, the
 * function's stamped chain view for one nested beyond the top level.
 * Where X names an object, the form is the object's record: the one
 * cached instance, wherever the name resolves — bare or qualified,
 * inside a member or outside it. The parser stamps the name and leaves
 * viewOf undefined; the checker resolves the name to the declaration
 * the form names — the function declaration or the object declaration —
 * and stamps it, so the emitter reads the view list, the record's out
 * bindings, or the object's getter call after every stamp is written —
 * whichever order the reference and the declaration were checked in.
 */
export interface NamedViewExpression {
  kind: "namedView";
  /** The name the form was written with. */
  name: string;
  /**
   * The declaration the checker resolved the name to — the function
   * declaration for the view form, the object declaration for the
   * record form. The emitter reads it where the reference stands:
   * inside an out fn member of the function declaration itself, the
   * declaration body's out bindings emit the record the member belongs
   * to; an object declaration emits the object's getter call — the one
   * cached instance; otherwise the function's viewNames decide —
   * undefined, a top-level function carries no list, reads the
   * program's view; a stamped list emits the same lazy-getter object
   * the function's own view uses.
   */
  viewOf: FunctionDeclaration | ObjectDeclaration | undefined;
}

/** A block in expression position; its value is its final expression's value. */
export interface BlockExpression {
  kind: "blockExpr";
  statements: Statement[];
}

/** A borrow: &E creates a reference to its operand; &mut E creates a mutable reference. */
export interface BorrowExpression {
  kind: "borrow";
  operand: Expression;
  mutable: boolean;
}

/** A dereference: *E reads the value a reference points to. */
export interface DerefExpression {
  kind: "deref";
  operand: Expression;
}

/** A unary + or - operator applied to its operand. */
export interface UnaryExpression {
  kind: "unary";
  op: string;
  operand: Expression;
}

/** A binary operation: left op right. */
export interface BinaryExpression {
  kind: "binary";
  op: string;
  left: Expression;
  right: Expression;
}

/** An assignment: target = value; only let mut targets are permitted. */
export interface AssignExpression {
  kind: "assign";
  target: Expression;
  value: Expression;
}

/** A call: the callee invoked with type arguments and arguments. */
export interface CallExpression {
  kind: "call";
  callee: Expression;
  /**
   * The explicit type arguments the call was written with —
   * `pass<I32>(100)` carries one — or undefined when the call carried
   * none, and the checker then infers a generic callee's type
   * parameters from the arguments.
   */
  typeArgs?: BaseType[];
  args: Expression[];
  /**
   * The callee's return type after type-argument substitution, stamped
   * by the checker on a generic call whose substituted return is fully
   * resolved: the tag, kind, and inference readers take the stamp in
   * preference to the declaration's own return type. Undefined when
   * the callee declares no type parameters, no return annotation, or a
   * substituted return that left a type parameter unresolved.
   */
  instantiatedReturn?: BaseType | FnType;
}

/** A member access: object.property. */
export interface MemberExpression {
  kind: "member";
  object: Expression;
  property: string;
  /**
   * The field's type after type-parameter substitution, stamped by the
   * checker on a struct field read whose substituted field type is fully
   * resolved: the tag and kind readers take the stamp, so a read of an
   * instantiated field satisfies an annotation the field's type fits.
   * Undefined when the object is no struct value, the struct declares no
   * such field, the declaration carries no type parameters (the field's
   * declared type stands as stamped), or a substitution left a type
   * parameter unresolved.
   */
  fieldType?: BaseType | FnType;
}

/** An index access: object[index]. */
export interface IndexExpression {
  kind: "index";
  object: Expression;
  index: Expression;
}

/** An array literal: a comma-separated list of elements. */
export interface ArrayLiteral {
  kind: "array";
  elements: Expression[];
}

/** A struct literal: the name of the struct it constructs, its type arguments, and its field initializers. */
export interface StructLiteral {
  kind: "structLiteral";
  name: string;
  /**
   * The explicit type arguments the literal was written with —
   * `Box<I32> { value : 5 }` carries one — or undefined when the literal
   * carried none, and the checker then infers a generic struct's type
   * parameters from the field initializers.
   */
  typeArgs?: BaseType[];
  /**
   * Each type parameter's instantiated type after the literal resolved
   * them, stamped by the checker on a generic struct's literal: an
   * explicit type argument's or an inferred one's, undefined at a
   * position no initializer resolved. A binding initialized by the
   * literal carries the stamp, and a member read of the binding
   * substitutes the field types through it.
   */
  instantiatedTypeArgs?: (BaseType | undefined)[];
  fields: StructLiteralField[];
}

/** A struct literal's field initializer: a field name and its value. */
export interface StructLiteralField {
  name: string;
  value: Expression;
}

/** An if expression: a boolean condition selects between two branch expressions; the else branch is required. */
export interface IfExpression {
  kind: "if";
  condition: Expression;
  then: Expression;
  alternative: Expression;
}

/** A match expression: a scrutinee and case clauses; the first matching case wins. */
export interface MatchExpression {
  kind: "match";
  scrutinee: Expression;
  cases: CaseClause[];
}

/** A match case: a pattern and the body expression that produces its value. */
export interface CaseClause {
  kind: "case";
  pattern: MatchPattern;
  body: Expression;
}

/** A _ wildcard pattern: matches any scrutinee value. */
export interface WildcardPattern {
  kind: "wildcard";
}

/** A match pattern: a literal value, the _ wildcard, or a struct case. */
export type MatchPattern =
  | NumberLiteral
  | BooleanLiteral
  | CharacterLiteral
  | StringLiteral
  | WildcardPattern
  | StructCase;

/**
 * A match case's struct pattern: the struct the case decides by and
 * the field entries it binds. The entries are the is-pattern's rule
 * for rule — a declared field's name, a colon, and the one name the
 * entry binds — empty when the case stands bare (`case None<I32>`),
 * and their names bind in the case body's scope.
 */
export interface StructCase {
  kind: "structCase";
  /**
   * The struct the case decides by: the name and optional type
   * arguments the case pattern wrote, or the form an alias target
   * resolved to in the resolve pass. The checker admits the case only
   * on a struct.
   */
  type: BaseType | FnType;
  fields: StructPatternField[];
}

/**
 * A struct pattern: the field list an is-check's pattern binds —
 * `Name { field : name, ... }`. Each entry names a field the struct
 * declares and the name the entry binds in the then branch's scope;
 * the parser admits binding names only — a literal value or a nested
 * pattern is no entry — and the checker admits the form only as an
 * if condition's entire is-check.
 */
export interface StructPattern {
  kind: "structPattern";
  fields: StructPatternField[];
}

/** A struct pattern's field entry: the field it reads and the name it binds. */
export interface StructPatternField {
  name: string;
  binding: string;
  /**
   * The field's instantiated type after the operand's instantiation
   * resolved it, stamped by the checker on every entry a pattern
   * validates: a substitution's result, or undefined where the operand
   * carries no instantiation and the read erases. The emitter's
   * environment entry for the binding reads the stamp — a
   * reference-typed field boxes the name, and a specific integer's
   * field pins its tag.
   */
  fieldType?: BaseType | FnType;
}

/** A type-check expression: the operand's runtime type against a type name, array type, or reference type. */
export interface IsExpression {
  kind: "is";
  operand: Expression;
  type: BaseType | FnType;
  /**
   * Whether the check is the member-exposure form: the target is a bare
   * structType name the struct table does not name, which the pre-check
   * admits only when a let or fn declares it. The parser stamps false;
   * the checker stamps true when the form applies, and the emitter asks
   * whether the operand exposes the name as a member.
   */
  exposure: boolean;
  /**
   * The struct pattern the is-check was written with — `temp is
   * Some<I32> { value : foo }` carries one — or undefined when no
   * pattern stands. The parser attaches a pattern wherever an is-check
   * is written; the checker admits it only as an if condition's entire
   * is-check, where the entries' names bind in the then branch.
   */
  pattern?: StructPattern;
}

/** A struct type: a reference to a struct declaration; the checker resolves the name against the program's struct table. */
export interface StructType {
  kind: "structType";
  name: string;
  /**
   * The type arguments written between the name and what follows —
   * `Option<I32>` in an annotation carries one — or undefined when the
   * position carried none. The parser attaches the list speculatively in
   * type position; the is-check's compile-time gate, the alias
   * substitution, and the emitter's instantiated form read it.
   */
  typeArgs?: BaseType[];
}

/**
 * A union type: two or more type forms separated by `|`. A value
 * satisfies the union when it satisfies any one member; the members are
 * base types — a union does not nest, and a function type is no member
 * the grammar admits. The parser builds a union wherever a type is
 * allowed, and the is-check's target rejects one, keeping `is` to a
 * single type form.
 */
export interface UnionType {
  kind: "unionType";
  members: BaseType[];
}

/**
 * The type names the is operator recognizes, plus Void. Str is the
 * string type: a bare is Str is a string shape check, and a string
 * literal — a pointer to its static data — is checked as *Str. Void is
 * the no-value promise: the parser produces it only for a fn
 * declaration's return annotation — the one position that admits it —
 * and never as an is operator's target or in any other type position,
 * where the name stays an ordinary identifier.
 */
export type TypeName = "Int" | "Bool" | IntTypeName | "Str" | "Void";

/** The integer type names: each accepts a numeric literal suffix and carries a value range. */
export type IntTypeName = "U8" | "U16" | "U32" | "I8" | "I16" | "I32";

/** The tag a numeric value carries: the generic Int, or one specific integer type. */
export type Tag = "Int" | IntTypeName;

/** An array type: elements of one type name with an exact length, or no length at all when a reference pointee omits it ([I32]). */
export interface ArrayType {
  kind: "arrayType";
  element: TypeName;
  /** The exact length the type pins, or undefined when the pointee grammar wrote none. */
  length: number | undefined;
}

/**
 * The type a reference pointee may carry: a type name, an array type, a
 * length-pinned string, or another reference type (mutable, shared, or
 * global). The pointee grammar is independent of the base grammar — it
 * admits no struct or literal type — so `*Point` and `*"foo"` are parse
 * errors.
 */
export type RefPointee =
  | TypeName
  | ArrayType
  | PinnedStringType
  | MutRefType
  | SharedRefType
  | GlobalRefType;

/** A mutable reference type: a reference whose pointee is a ref pointee. */
export interface MutRefType {
  kind: "mutRefType";
  pointee: RefPointee;
}

/** A shared reference type: a snapshot reference whose pointee is a ref pointee. */
export interface SharedRefType {
  kind: "sharedRefType";
  pointee: RefPointee;
}

/**
 * A length-pinned string type: `Str[n]` is the type of a string of exactly
 * `n` characters — the string counterpart of the array `[Str; n]`, which the
 * bracket notation keeps. A string literal is the type's natural value: it
 * carries the length-pinned string type of its own character count, so an
 * annotation `Str[n]` admits a literal only when the literal's length is n.
 * Everywhere else the type behaves as a string: string-ness, the `.length`
 * member, and the kind rules all see a string.
 */
export interface PinnedStringType {
  kind: "pinnedStringType";
  /** The exact character count the type pins. */
  length: number;
}

/**
 * A global reference type: `*global T` is a reference to T stored for the
 * whole program's lifetime — the .data-section idea, Tuff's counterpart to
 * Rust's `&'static T`. The `global` qualifier sits right after the `*`,
 * parallel to `*mut`, but it does not box: unlike `*T` and `*mut T`, a
 * global reference's value binds directly, and a string literal is one —
 * `"test"` naturally carries the type `*global Str[4]`. The qualifier marks
 * storage; for matching it is transparent, so `*global Str[n]` and `Str[n]`
 * admit the same values by length.
 */
export interface GlobalRefType {
  kind: "globalRefType";
  pointee: RefPointee;
}

/**
 * A literal type: the type whose only value is that exact literal. A
 * string literal type pins the string's characters, a boolean literal type
 * pins the boolean, and a numeric literal type — a number literal, or a
 * character literal taken as its code point — pins the number. The
 * annotation check accepts the literal itself and nothing else; everywhere
 * else the value behaves as its family's kind: string-ness, tags, and the
 * kind rules all see the base type.
 */
export interface LiteralType {
  kind: "literalType";
  /**
   * The pinned value the comparisons read: the string's characters
   * unescaped, the number's value — a character literal's is its code
   * point — or the boolean.
   */
  value: string | number | boolean;
  /**
   * The numeric family's tag slot, mirroring NumberLiteral's: the
   * validated suffix for a suffixed literal, the generic Int for a plain
   * integer, or undefined for a float, a character, a string, or a
   * boolean.
   */
  tag: Tag | undefined;
  /** The literal's source spelling — quotes, escapes, and suffix included — for diagnostics. */
  source: string;
}