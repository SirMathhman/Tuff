# Tuff Architecture

## Definitions

### Tuff source

A string of text that the interpreter accepts as input.

### Token

A positioned unit of source produced by the lexer (`INT`, `IDENT`, `LET`, `MUT`, `FN`, `STRUCT`, `IF`, `ELSE`, `WHILE`, `MATCH`, `CASE`, `IS`, `WILDCARD`, `ARROW`, `TRUE`, `FALSE`, `PLUS`, `MINUS`, `MULTIPLY`, `DIVIDE`, `PLUS_EQ`, `MINUS_EQ`, `MULTIPLY_EQ`, `DIVIDE_EQ`, `LOGICAL_OR`, `LOGICAL_AND`, `PIPE`, `NOT`, `DOT`, `LT`, `LTE`, `GT`, `GTE`, `EQEQ`, `NEQ`, `EQ`, `COLON`, `NAMESPACE`, `SCOPE`, `SEMICOLON`, `LPAREN`, `RPAREN`, `LBRACE`, `RBRACE`, `LBRACKET`, `RBRACKET`, `COMMA`, `EOF`).

### Multi-character operators

Multi-character operators are lexed with one character of lookahead: `||`, `&&`, `<=`, `>=`, `==`, `!=`, `+=`, `-=`, `*=`, `/=`, `=>`. A lone `<`, `>`, or `&` is a lex error, while a lone `!` is the `NOT` token and a lone `|` is the `PIPE` token (the parser accepts it only inside an `is` type list and rejects it anywhere else). `::` is the `SCOPE` token, used only in qualified paths.

### The wildcard token

A lone `_` (not followed by an identifier character) is the `WILDCARD` token; `_` followed by identifier characters is an ordinary `IDENT`.

### Identifier

A run of letters, digits, and underscores that does not start with a digit.

### Keywords

The words `let`, `mut`, `fn`, `struct`, `if`, `else`, `while`, `match`, `case`, `is`, `true`, and `false` are lexed as the `LET`, `MUT`, `FN`, `STRUCT`, `IF`, `ELSE`, `WHILE`, `MATCH`, `CASE`, `IS`, `TRUE`, `FALSE`, and `NAMESPACE` keywords; every other identifier is an `IDENT`. `this` is lexed as an ordinary `IDENT` but is a reserved keyword, rejected in every declaration position, and `this.NAME` desugars to a current-scope variable reference, so `this` itself cannot be read as a plain variable. A bare `this` (not followed by `.`) evaluates to a snapshot of the bindings in scope, readable back by name through field access. In statement position, `this.NAME = value` (and compound forms) desugars to a plain assignment to `NAME`, and longer chains (`this.NAME.FIELD = value`, `this.NAME[0] = value`) desugar to the corresponding field or element write on `NAME`, so every write resolves through the named variable and the usual mutability rule applies (`let x = 0; this.x = 1` is rejected because `x` is not `mut`). The keyword `global` is lexed as `GLOBAL` and targets the top-level scope specifically: `global.this.NAME` reads or writes `NAME` at the top level even when an inner scope shadows it, and a bare `global.this` snapshots only the top-level bindings (unlike a bare `this`, which captures the current scope). Because it always resolves against the live top-level environment, `global.this.NAME` reflects later reassignments where a frozen `this` snapshot would not. A qualified `NAME.this` snapshots the named function's currently-executing frame — its parameters plus locals declared so far — so a nested body can reach an outer function's state by name; it errors at runtime when none is running. A call may apply to any postfix result, so `Counter().increment()` chains onto a snapshot.

### Type names

The words `Int`, `Bool`, and the eight fixed-width integer names (`U8`, `U16`, `U32`, `U64`, `I8`, `I16`, `I32`, `I64`) are primitive type names recognized only in type-name positions — after `is`, after the `:` of a let annotation, and after the `:` of a struct field: they stay ordinary `IDENT`s everywhere else (the parser checks them by value only in those positions), so they remain usable as variable names (`let Int = 1; Int is Int` works). In those same positions the parser also accepts any other identifier as a user-defined struct name, deferring resolution to validation against the struct table.

### Integer width suffixes

A letter immediately following an integer literal's digit run is a fixed-width suffix (`3U8`): the lexer reads it as part of the `INT` token and rejects any suffix outside the eight known widths as a lex error, so `3Z9` never reaches the parser.

### Mutability

A property of a binding, not of a name. A binding created by `let` is immutable; one created by `let mut` may be reassigned. Mutability travels with the binding through redeclaration: `let x = 1; let mut x = 2;` yields a mutable binding. Structs carry a second, independent mutability flag on each field (`struct P { mut x : Int }`); writing a field requires both — the binding holding the record must be `let mut` and the field itself must be declared `mut`.

### Grouping delimiter

A matched pair of tokens that delimit a sub-expression (`( )` and `{ }`). Both pairs are interchangeable; the parser validates that a closer matches its opener.

### Block

The AST node for a `{ }`-delimited group of statements followed by an optional trailing expression. A block is both an expression and a statement: its value is the trailing expression, or the last binding when there is none. In statement position, a block is a statement when there is nothing between its final `;` and the closing `}` (its body ends in `;}`); otherwise it remains an expression. The parsed program has exactly this shape — the top level is a block without delimiters.

### Function

A named value with typed parameters and an expression body (`fn name(a : Int) : Int => ...`). Parameters require annotations; the return type is optional and inferred from the body when omitted (a scope-returning body yields its own function's scope shape; other types are registered when the definition is validated, so recursion needs an annotation). A definition binds its name to a closure that captures the environment it is defined in, so a body may read captured bindings and see later mutations of them. Function names resolve independently of statement order, so recursion and forward calls both work. A call binds its arguments in a fresh scope whose parent is the closure's captured environment, so parameters shadow captured bindings while everything else resolves through the capture. A function may name any known function as its return type (`fn Stub() : Stub => ...`, or `fn increment() : Counter => ...` for another function's scope), declaring that it returns a scope snapshot; the body may produce that snapshot either as a bare `this` or as a qualified `NAME.this` naming the annotated function (see Scope snapshots), and the validator accepts both. The terminating `;` after a block-bodied function is optional since the block delimits itself.

### Struct

A named record of typed fields (`struct Point { x : Int, y : Int }`). Field types may be primitives, arrays, or other structs, so structs nest. A struct name lives in its own namespace, separate from variables and functions, and resolves independently of statement order, so a body may use a struct defined later in the same body. A struct literal (`Point { x : 3, y : 4 }`) builds a value; every field must appear exactly once, in any order, and each value must satisfy its declared type. Field access (`pt.x`) reads one field back out and yields the field's type. A field assignment (`pt.x = 5`, statement-only) writes one field of a record reached through a chain of accesses; compound operators desugar like variable assignments.

### Namespace

A named group of declarations (`namespace Foo { ... }`) whose members are reachable from outside only through a qualified path (`Foo::get`). Members are function definitions, struct definitions, constant `let` bindings (literal integer or boolean initializers, never `mut`), and nested namespaces. A qualified reference `A::B::c` names the member `c` inside namespace `B` inside namespace `A`; the path is outermost-first. A namespace name registers in the enclosing scope's namespace table, not the variable table, so a namespace and a variable may share a name. Members resolve independently of statement order like functions and structs: signatures register in the validator's pre-pass under their joined key (`Foo::get`), and constants register when their literal initializer is validated. At runtime a namespace statement registers each member as an ordinary environment binding under its joined key, so a qualified reference reads it exactly like any other name. A struct declared in a namespace keeps its own identity under the joined key (`Foo::Point`), usable in literals, annotations, and `is` checks.

### Value type

The types Tuff distinguishes at runtime: the primitives `int` and `bool`, arrays of a single element type, functions (closures), and structs (field records). The public `interpretTuff` result is a number or a number array, because a program's trailing value is never a bare function or struct.

### Integer widths

An integer may be plain (`int`) or one of the eight fixed-width types named by a literal suffix (`u8`, `u16`, `u32`, `u64`, `i8`, `i16`, `i32`, `i64`); each width is a distinct static type and a subtype of plain `int`, so a suffixed value satisfies a plain `Int` target but not the reverse. A suffixed literal must fit its width's two's-complement range (checked at parse time), and negating an unsigned width is a validation error because no negative value fits its range.

### Integer widening

Arithmetic and ordering comparisons widen their operands to the narrowest integer type whose range contains both — a plain `int` adopts a suffixed operand's width, same-sign widths take the larger, and a mixed-sign pair takes the smallest signed type that holds both ranges (`u16 + i16` widens to `i32`, `u32 + i16` to `i64`) — and report a validation error when no such type exists (`u64` and `i64`). Equality comparisons (`==`, `!=`) accept any two integer widths against each other. All integer widths evaluate to plain numbers at runtime, so overflow wraps like any `Number` arithmetic.

### Booleans

Booleans evaluate to 1 and 0 but never participate in arithmetic; only the logical operators (`||`, `&&`, `!`) accept them, and they accept nothing else.

### Comparisons

Comparisons yield booleans: ordering comparisons (`<`, `<=`, `>`, `>=`) take integers on both sides, while equality comparisons (`==`, `!=`) take two values of the same type — mixing an integer and a boolean is a type mismatch.

### Arrays

An array literal `[e1, e2, ...]` builds a homogeneous array (every element must share a type; elements cannot themselves be arrays), and indexing `a[i]` reads one element back out using an integer offset; indexing binds tighter than any binary operator. Out-of-bounds and negative offsets are evaluation errors.

### The is expression

The `is` expression tests an expression's static type against one or more named types — primitives or user-defined structs (`expr is Int`, `expr is Bool | Int`, `pt is Point`) — and yields a boolean that is true when the operand's type appears anywhere in the list; because a boolean and an integer share a numeric value at runtime, the check is resolved from the operand's inferred type during validation, never from its value. A name that is neither a primitive nor a struct in scope is a validation error.

### Type annotations

A value's type travels with it through bindings and block boundaries. A let may declare its type with an annotation — a bare name (`let x : Int = 5`), an array form (`let a : [Int; 3] = [1, 2, 3]`), or a struct name (`let pt : Point = Point { ... }`) — and the initializer must match it; the binding takes the declared type, so a declared array length travels with the name through later assignments and indexing. An inferred array literal carries no length, so when an initializer is checked against a declared `[Element; Length]` the missing length acts as a wildcard: it matches any declared length, while two declared lengths must agree. That wildcard applies only at the annotation check, never to the identity comparisons used elsewhere.

### Environment

The mapping from variable names to bindings during evaluation. A binding carries a value and its mutability flag; the value's type is tracked statically by the validator, not at runtime. The environment is threaded through the evaluator so references and assignments resolve against the bindings in scope. The top-level environment carries a `root` pointer to itself, and every nested environment inherits it, so `global.this` reads and writes always reach the outermost bindings no matter how deep the call chain runs.

### Validation stage

The pass between parse and evaluate that walks the AST without executing anything, resolving every variable reference and assignment target against the bindings in scope and inferring every expression's type. Name-related and type-related errors surface here as `validate` diagnostics, before any arithmetic runs.

### Precedence level

A rank at which operators bind. Operators at the same level are left-associative; a higher level binds tighter than a lower one (e.g. `*` binds tighter than `+`).

### Result monad

The project's error-handling convention. Every fallible operation returns `Result<T, E>`; `throw` is banned by lint.

### Structured diagnostic

An error value that identifies _what_ failed, _where_ in the source it occurred, _why_ it is an error, and _what the caller can do_ to fix it.

## Structure

The package is a small interpreter built as a strict one-way pipeline. Each stage owns one transformation and knows nothing about the stages after it:

```
src/index.ts            <- public API (re-exports only; no logic)
  +-- src/interpreter.ts   <- orchestration: source -> Result<Value>
       +-- src/lexer.ts    <- source string -> positioned Token[]
       +-- src/parser/     <- Token[] -> Program (recursive descent)
       |     +-- index.ts  <- re-exports parse (the stage's public face)
       |     +-- factor.ts, expressions.ts, statements.ts, field-assign.ts, index-assign.ts <- internal rule files
       +-- src/validate/   <- Program -> Program (name resolution + type inference, no execution)
       |     +-- index.ts  <- re-exports validate; types.ts <- shared type leaf; field-assign.ts <- the field-write rule; index-assign.ts <- the element-write rule
       +-- src/evaluator/  <- Program + environment -> Value
       |     +-- index.ts  <- re-exports evaluateProgram
       +-- src/ast.ts      <- AST node type definitions (leaf)
       +-- src/intwidth.ts <- integer-width domain: ranges, unsignedness, widening (leaf)
       +-- src/errors.ts   <- structured diagnostics + formatter (leaf)
       +-- src/result.ts   <- Result monad type (leaf)
test/*.test.ts       <- behavior tests for the public API, one file per feature
scripts/check-file-limit.mjs <- maintenance script enforcing the file-count limit
```

### File layout

Source modules live in `src/`, tests in `test/`, and maintenance scripts in `scripts/`. Two size limits are enforced as part of `npm run lint`: a hard limit of 10 non-hidden files per directory, checked by `scripts/check-file-limit.mjs` (adding an eleventh file to any directory fails the build until the code is reorganized), and a hard limit of 1000 content lines per file, checked by the local `max-content-lines` ESLint rule (a content line carries at least one token; blank lines and comment-only lines never count). Both limits exist so growth forces reorganization while the codebase is still small enough to reorganize cheaply. Each pipeline stage lives in its own subdirectory whose `index.ts` re-exports the stage's single entry point (`parse`, `validate`, `evaluateProgram`) — the dependency graph is unchanged from a flat layout, only the paths deepen. This keeps `src/` itself under the file limit while a new top-level module can still be added, and gives each stage room to grow into internal rule files without touching the rest of the package. The validator already did: its pure leaf helpers live in `src/validate/helpers.ts`.

### Dependency direction

`index -> interpreter -> {lexer, parser, validate, evaluator, ast, intwidth, errors, result}`. No module may import from a module that imports it (no cycles). `ast.ts`, `intwidth.ts`, `errors.ts`, and `result.ts` are leaf modules; they import nothing from the package. The validator and the evaluator both depend only on `ast`, `errors`, and `result` — neither on the lexer or parser — so each pipeline stage stays independently testable.

### Module responsibilities

| Module           | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`       | Re-export the public surface (`interpretTuff`, `lex`, `parse`, `Result`, the AST and diagnostic types). No logic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `interpreter.ts` | Orchestrate lex -> parse -> validate -> evaluate. The only module that calls all four.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `lexer.ts`       | Convert raw source into a flat, positioned token array. Identifiers are letters/digits/underscores not starting with a digit; `let`, `mut`, `fn`, `struct`, `if`, `else`, `while`, `match`, `case`, `is`, `true`, and `false` are keywords; a lone `_` is the `WILDCARD` token; a lone `.` is the `DOT` token; multi-character operators (`\|\|`, `&&`, `<=`, `>=`, `==`, `!=`, `+=`, `-=`, `*=`, `/=`, `=>`) are lexed with one character of lookahead, a lone `!` is the `NOT` token, a lone `\|` is the `PIPE` token, and a lone `&`, `<`, or `>` is a lex error. Report the first invalid character. |
| `parser/`        | Consume tokens and build a `Program` via recursive descent: let, assignment, field-assignment, index-assignment, block, if, while, and fn statements, match expressions, function calls as postfix, one function per precedence level (logical-or/and lowest, then relational, then unary-not, then additive, then multiplicative), and shared program-body parsing for top-level source and block bodies. `index.ts` re-exports `parse`; internal rule files live alongside it.                                                                                                                                                             |
| `validate/`      | Walk a parsed `Program` without executing anything: resolve every variable reference and assignment target against the bindings in scope, infer each expression's type, and enforce every type rule statically. Report structured `validate` diagnostics. `index.ts` re-exports `validate` and holds the expression walk; `types.ts` is a shared leaf holding the type vocabulary (`TuffType`, the tables, `formatType`, `typesEqual`, and the diagnostic builders); `statements.ts` builds the mutually recursive program/statement rules via a factory closed over `validateExpression`; `namespaces.ts` registers and validates namespace and object members; `qualified.ts` resolves qualified references and calls; `field-assign.ts` holds the field-write rule (both-mut check) and `index-assign.ts` the element-write rule (mutable-binding check); each receives `validateExpression` as a parameter rather than importing it, so the dependency direction stays one-way. Depends only on `ast`, `errors`, and `result`.                                                                                                                                                                                                                                                               |
| `evaluator/`     | Walk a validated `Program` with a threaded environment and compute its value. Type rules are enforced statically by the validator; the evaluator reports only runtime failures such as division by zero. `index.ts` re-exports `evaluateProgram`; `core.ts` holds the program/statement/expression walks; `types.ts` is a shared leaf holding the value and environment vocabulary (`Value`, `Env`, `EvalContext`, and the value interfaces); `objects.ts` registers objects and resolves their member/scope/call-frame rules. Depends only on `ast`, `errors`, and `result`.                                                                                                                                                                                                                                                                                                         |
| `ast.ts`         | Define AST node types: expressions form a tree of literals, operators, variable references, assignments, and blocks; statements are let, assignment, block, if, and while; programs are statement lists plus an optional tail. Also owns the type-name vocabulary (`TypeName`, `typeNameToTuffType`, `isTypeName`) and the width-suffix vocabulary (`IntWidth`, `INT_WIDTHS`, `isIntWidth`). Pure type definitions.                                                                                                                                                                                      |
| `intwidth.ts`    | Own the integer-width domain as a leaf: each width's two's-complement range, whether a width is unsigned, and the widening rule that picks the result type of an arithmetic operation on two integer types (or reports that none exists, as for `u64` and `i64`). Used by the parser (suffixed-literal range check) and the validator (arithmetic result type); neither stage re-derives ranges or widening on its own.                                                                                                                                                                                  |
| `errors.ts`      | Define the structured diagnostic union and its user-facing formatter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `result.ts`      | Define the `Result<T, E>` monad type used by every fallible stage. Pure type definitions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## The AST

### The AST is a tree, not a flat list

The ideal AST represents an expression as a tree whose shape encodes operator precedence and scope:

```
IntWidth     = "U8" | "U16" | "U32" | "U64" | "I8" | "I16" | "I32" | "I64"
Expression   = IntLiteral | BoolLiteral | ArrayLiteral | IndexExpression | BinaryOp | Comparison | LogicalOr | LogicalAnd | UnaryOp | IfExpression | MatchExpression | TypeCheck | VarRef | QualifiedRef | ScopeExpression | FunctionCall | StructLiteral | FieldAccess | AssignExpression | Block
IntLiteral   = { kind: "int"; value: number; width?: IntWidth; position: number }
BoolLiteral  = { kind: "bool"; value: boolean; position: number }
ArrayLiteral = { kind: "array_literal"; elements: Expression[]; position: number }
IndexExpression = { kind: "index"; target: Expression; index: Expression; position: number }
BinaryOp     = { kind: "binop"; op: BinOp; left: Expression; right: Expression; position: number }
Comparison   = { kind: "comparison"; op: CompOp; left: Expression; right: Expression; position: number }
LogicalOr    = { kind: "logical_or"; left: Expression; right: Expression; position: number }
LogicalAnd   = { kind: "logical_and"; left: Expression; right: Expression; position: number }
UnaryOp      = { kind: "unary"; op: "-" | "!"; operand: Expression; position: number }
IfExpression = { kind: "if"; condition: Expression; thenBranch: Expression; elseBranch: Expression | null; position: number }
MatchExpression = { kind: "match"; subject: Expression; cases: MatchCase[]; position: number }
MatchCase    = { pattern: MatchPattern; body: Expression; position: number }
MatchPattern = IntMatchPattern | BoolMatchPattern | WildcardMatchPattern
IntMatchPattern    = { kind: "int"; value: number; width?: IntWidth; position: number }
BoolMatchPattern   = { kind: "bool"; value: boolean; position: number }
WildcardMatchPattern = { kind: "wildcard"; position: number }
TypeCheck    = { kind: "type_check"; operand: Expression; typeNames: TypeNameRef[]; position: number; resolved: boolean }
TypeNameRef  = { name: string; position: number }
VarRef       = { kind: "var"; name: string; global?: boolean; position: number }
QualifiedRef = { kind: "qualified"; path: string[]; position: number }
ScopeExpression = { kind: "scope"; global?: boolean; fnName?: string; position: number }
FunctionCall = { kind: "call"; callee: Expression; args: Expression[]; position: number }
StructLiteral = { kind: "struct_literal"; name: string; path?: string[]; fields: StructLiteralField[]; position: number }
StructLiteralField = { name: string; value: Expression; position: number }
FieldAccess  = { kind: "field"; target: Expression; field: string; position: number }
AssignExpression = { kind: "assign"; target: VarRef; value: Expression; position: number }
Block        = { kind: "block"; statements: Statement[]; tail: Expression | null; position: number }
Statement    = LetStatement | AssignExpression | FieldAssign | IndexAssign | Block | IfExpression | WhileStatement | FunctionDef | StructDef | NamespaceDef
LetStatement = { kind: "let"; name: string; mutable: boolean; annotation: TypeAnnotation | null; initializer: Expression; position: number }
TypeAnnotation = TypeName | ArrayAnnotation | StructAnnotation
ArrayAnnotation = { element: TypeName; length: number }
StructAnnotation = { kind: "struct"; name: string; position: number }
WhileStatement = { kind: "while"; condition: Expression; body: Statement; position: number }
SelfReturnAnnotation = { kind: "self"; name: string; position: number }
FunctionDef  = { kind: "fn"; name: string; params: FunctionParam[]; returnType: TypeName | SelfReturnAnnotation | null; body: Expression; position: number }
FunctionParam = { name: string; type: TypeName; position: number }
StructDef    = { kind: "struct"; name: string; fields: StructField[]; position: number }
NamespaceDef = { kind: "namespace"; name: string; statements: Statement[]; position: number }
StructField  = { name: string; type: TypeAnnotation; mutable: boolean; position: number }
FieldAssign  = { kind: "field_assign"; target: Expression; field: string; value: Expression; position: number }
IndexAssign  = { kind: "index_assign"; target: Expression; index: Expression; value: Expression; position: number }
Program      = { statements: Statement[]; tail: Expression | null }
```

### The type-name vocabulary

`TypeName` is the single source of truth for the primitive type-name vocabulary (`"Int" | "Bool"` plus the eight fixed-width integer names, `IntWidth`), exported from `ast.ts` alongside `typeNameToTuffType` (name → inferred-type mapping) and `isTypeName` (string validator). The `is` type list is typed with `TypeNameRef` (`{ name: string; position: number }`), whose `name` may be a primitive type name or a user-defined struct name — resolution against the struct table happens during validation, so the parser accepts any identifier in a type-name position. A let annotation is typed with `TypeAnnotation`, which is a bare `TypeName`, an `ArrayAnnotation` (`{ element: TypeName; length: number }`) parsed from the `[Element; Length]` form, or a `StructAnnotation` naming a user-defined struct; the validator resolves each form through `annotationToTuffType`, and an array annotation's declared length becomes part of the binding's static type (a missing length on an inferred array is a wildcard that matches any declared length). `IntWidth` is the shared vocabulary for the literal suffixes: the lexer validates a suffix against it, and `IntLiteral`/`IntMatchPattern` carry an optional `width` field typed by it. Adding a primitive is still one edit to the union and the mapping in the leaf module.

### Logical operators are distinct nodes

`LogicalOr` and `LogicalAnd` are distinct node kinds rather than `BinOp` cases because their semantics differ from arithmetic in two ways: both operands must be booleans (an integer operand is a type mismatch, mirroring how arithmetic rejects booleans), and evaluation short-circuits — `||` skips the right side when the left is true, `&&` skips it when the left is false. Keeping them separate nodes keeps the evaluator's dispatch honest about which rules apply to which operator.

### Unary operators share one node

`UnaryOp` carries either `-` (arithmetic negation, integer operand) or `!` (logical not, boolean operand). The two operators share one node kind because they share shape (one operand, one result) and differ only in the type rule the validator enforces per operator; the evaluator maps `!` over 1/0 values.

### Comparisons are distinct nodes

`Comparison` is likewise a distinct node kind rather than a `BinOp` case because its type rule differs from arithmetic: ordering comparisons take integers on both sides, equality comparisons take two values of the same type, and the result is always a boolean. The rule is enforced statically by the validator (`checkComparison`); the evaluator only computes the numeric result. Comparisons are left-associative like every other level, so `1 < 2 < 3` parses as `(1 < 2) < 3` and fails validation with a type mismatch — chaining is not a language feature.

### If expressions

`IfExpression` is a distinct node kind because it is the first construct whose evaluation depends on a value: the condition is evaluated, and then exactly one branch is. It sits at factor precedence (tightest), so `1 + if (c) 2 else 3` groups as `1 + (if (c) 2 else 3)` and `if (c) 1 else 2 * 3` groups as `if (c) 1 else (2 * 3)`. Its type rule is the first that relates two sub-expressions to each other rather than to a fixed expected type: the condition must be a boolean, and the two branches must share a type; the expression's type is that shared branch type. In if-statement form the `elseBranch` field is `null` (a missing else branch), which the parser produces only in statement position — for a block then-branch (self-delimiting) or for an expression then-branch terminated by a `;`. Like the short-circuiting logical operators, the validator walks every present sub-expression unconditionally (a name error in the dead branch is still reported), while the evaluator evaluates only the chosen branch — so `if (true) 1 else 1 / 0` succeeds.

### While statements

`WhileStatement` is a statement-only node kind (it appears in the `Statement` union but not `Expression`) because a loop produces no value: its `body` is a single `Statement`, and the loop's only effect is on the environment. The condition must be a boolean, checked statically like an if condition. Because it yields nothing, the evaluator's shared statement rule returns a "no value" outcome for it, exactly as it does for an else-less if-statement whose condition is false, so a loop never overwrites the previous statement's value.

### Match expressions

`MatchExpression` is an expression that selects one arm's value by comparing a subject against each pattern in order: `match (subject) { case PATTERN => expression; ... }`. A pattern is an integer literal, a boolean literal, or the `_` wildcard. It sits at factor precedence like `if`, so `1 + match (x) { ... }` groups as `1 + (match ...)`. Its type rules are enforced statically: every pattern must name a value of the subject's type, the arms must be exhaustive (a boolean subject needs both `true` and `false` or a `_`; an integer subject needs a `_`), and every arm body must share a type — that shared type is the match's type. Like an if-expression, the validator walks every arm unconditionally while the evaluator runs only the first matching arm. Duplicate literal patterns are legal and simply never match — the first matching arm wins (`match (true) { case true => 1; case true => 2; case false => 3; }` yields 1); exhaustiveness counts distinct coverage, so duplicates do not satisfy a missing value.

### Struct definitions, literals, and field access

Three node kinds cover structs. `StructDef` is a statement (`struct Name { field : Type, ... }`) that declares a named struct; like a function definition it has no runtime effect and yields no value. `StructLiteral` is an expression (`Name { field : expr, ... }`) that builds a value of a named struct; its fields are checked during validation against the definition — every field must appear exactly once, in any order, and each value must satisfy its declared type. `FieldAccess` is a postfix expression (`target.field`) that reads one field back out; it sits at postfix precedence alongside indexing and calls, so `pt.x + 1` groups as `(pt.x) + 1`. A struct's static type is its name; two structs with identical fields but different names are distinct types.

### Namespaces and qualified references

`NamespaceDef` is a statement (`namespace Name { member* }`) whose members are function definitions, struct definitions, constant `let` bindings, and nested namespaces — the parser rejects any other statement, `mut`, and non-literal initializers at parse time. `QualifiedRef` is an expression carrying the path outermost-first (`A::B::c` carries `["A", "B", "c"]`); it sits at factor precedence, so `Foo::x + 1` groups as `(Foo::x) + 1`. A struct literal of a namespaced struct (`Foo::Point { ... }`) keeps the struct's own name in `name` and its namespace in `path`, so the literal node stays uniform with the top-level form. The ideal AST keeps the path as an array everywhere: the joined key (`Foo::get`) is a lookup spelling, not a representation, and every stage derives it from the same path through one shared helper rather than re-joining ad hoc.

### Type checks

`TypeCheck` is a distinct node kind for the `is` expression: `expr is Int`, `expr is Bool`, or `expr is Bool | Int` tests the operand's static type and yields a boolean that is true when the operand's type appears anywhere in the list. It sits at relational precedence (the left operand is a full `not`-level expression, so `1 + 2 is Int` groups as `(1 + 2) is Int`, and it binds tighter than `&&`/`||`). The right side is a type list, not an expression: the parser accepts one or more identifiers after `is`, separated by `|`, and validation resolves each against the primitive vocabulary or the struct table, rejecting an unknown name. The `|` separator is the `PIPE` token, which the lexer emits for any lone `|`; outside a type list the parser rejects it as an unexpected token. Because booleans and integers share a numeric value at runtime (`true` and `1` both evaluate to 1), the check cannot be decided from the evaluated operand; the validator resolves it from the operand's inferred type and stores the answer in the node's `resolved` flag, which the evaluator then reads after evaluating the operand (so the operand's own errors still surface). The node's result type is always `bool`.

### Assignment expressions

`AssignExpression` appears in the `Expression` union because its evaluation is a value-carrying operation (it yields the assigned value). The grammar produces it at factor precedence (`IDENT '=' expression`), so `x = 1` is an expression wherever an expression is allowed — including as an else-less if-statement's then branch (`if (false) x = 1;`). Compound assignments (`+=`, `-=`) remain statement-only: they desugar into an `AssignExpression` whose value is a binary op, and the parser does not parse them at factor level. The evaluator handles both entry points through one shared rule, so the asymmetry costs nothing.

### Field assignments

`FieldAssign` is a statement-only node (`pt.x = 5`, `o.inner.v = 2`) because writing a field has no value-carrying use in expression position today — unlike `AssignExpression`, which appears in the `Expression` union. Its `target` is the record _holding_ the assigned field (a variable for `p.x`, a nested field access for `o.inner.v`), kept separate from the final field name so the node mirrors `FieldAccess`: `target.field` is the full access being written. The write rule requires both mutability flags — the binding at the chain's root must be `let mut` and the field itself declared `mut`. Compound operators desugar like variable compounds: `p.x += e` becomes a `FieldAssign` whose value is a `BinaryOp` with the full access on the left, so every existing rule applies unchanged. If field writes ever gain expression-position uses, that is the moment to promote the node into the `Expression` union.

**Compound assignments desugar at parse time; they have no AST node of their own.** `x op= e` (`op` ∈ `+ - * /`) is rewritten by `parseAssignStatement` into the existing `AssignExpression` whose value is a `BinaryOp` with a fresh `VarRef` of the target on the left: `x += e` becomes `x = x + e`. No new node kind, no new validator or evaluator case — every existing rule (defined-and-mutable target, operand types, division by zero) applies unchanged, and each diagnostic lands where the desugared tree places it: the target check at the target's position, an operand type mismatch at the operator's position, division by zero at the operator's position. If compound operators ever need semantics that differ from the desugaring (e.g. evaluating the target once for side-effectful targets), that is the moment to introduce a dedicated node.

### Index assignments

`IndexAssign` is the array-element counterpart of `FieldAssign` (`x[0] = 1`, `o.arr[0] = 2`), also statement-only. Its `target` is the array _holding_ the assigned element (a variable for `x[0]`, a nested access such as `o.arr` for `o.arr[0]`), kept separate from the `index` expression so the node mirrors `IndexExpression`: `target[index]` is the full access being written. The write rule requires only one mutability flag — the binding at the chain's root must be `let mut`; arrays carry no per-element `mut` flag, unlike struct fields. The index must be an integer and the value must match the array's element type. Compound operators desugar exactly like field compounds: `x[0] += e` becomes an `IndexAssign` whose value is a `BinaryOp` with the full access on the left.

### Why a tree, not a flat list

A flat `Term[]` (a list of `{ op, value }`) is a degenerate case that only works when every operator shares one precedence level. The moment the grammar gains a second level (`*`/`/`), a flat list cannot express that `2 + 3 * 4` groups as `2 + (3 * 4)`. The tree expresses grouping structurally, so adding an operator never changes the node shape — only the parser rules and the evaluator's dispatch.

### A program is a block without delimiters

The top-level grammar (`stmt* expr?`) and the body of a `{ }` block are the same production. The parser therefore has one shared `parseProgram` rule used in both places, and the evaluator has one shared `evaluateProgram` that executes statements in order and returns the tail's value (or the last statement's value). A `Block` node is just a delimited `Program`. Each statement runs through one shared `evaluateStatement` rule whose result can mean "no value" (a while loop, or an else-less if-statement whose condition is false); the program body and a while loop's body both call it, so a loop's single-statement body reads identically to a top-level statement. This keeps scoping rules in exactly one place: a block's bindings are visible to its tail and to later statements, and nothing else.

### Statements are disambiguated by lookahead

One shared `parseStatement` rule distinguishes the statement kinds by peeking ahead: `LET` starts a let statement; `IDENT` followed by `EQ` or a compound-assignment token (`+=`, `-=`, `*=`, `/=`) starts an assignment (statement form wins over the factor-level one); `this` followed by `.` IDENT and an assignment-shaped chain desugars to the matching statement kind on the named variable — the parser skips the `this .` prefix and re-dispatches, so `this.x = v`, `this.p.x = v`, and `this.a[0] = v` become plain, field, and element writes; `IDENT` followed by `DOT` starts a field assignment only when the chain of `.` IDENT steps ends in an assignment operator (`isFieldAssignStart` scans ahead), so a plain field-access tail falls through; `IDENT` starts an index assignment only when a postfix chain of `.` IDENT and `[ ... ]` steps (brackets balanced) ends in an assignment operator (`isIndexAssignStart` scans ahead), so a plain indexing tail falls through — every scan stays bounded by the token stream (an unclosed `[` ends the scan, not the parser); `LBRACE` starts a block statement when the token before the matching `}` is a semicolon; `IF` starts an if-statement; `WHILE` starts a while statement; `FN` starts a function definition; `STRUCT` starts a struct definition; anything else ends the statement loop and begins the trailing expression. A block whose body has a trailing expression stays an expression, so `{ 2 + 3 } * 4` multiplies. An `if` is consumed as a statement in statement position, but whether it _behaves_ as a statement or an expression is decided by branch shape (see below). If a future statement kind also starts with `IDENT`, the lookahead must grow or the grammar must be restructured — flag any such addition as a design decision.

### Ifs are statements or expressions by branch shape

The parser always consumes an `if` in statement position as a statement, so a following expression becomes the program's tail. Validation then decides its semantics from the branches: when the then branch is a block and the else branch is absent or a block, it is an **if-statement** — each branch is a statement body, so neither needs to produce a value nor share a type (`let mut x = 0; if (true) { x = 1; } else { x = 2; } x` works). An if-statement may omit the else branch entirely (`let mut x = 0; if (false) { x = 1; } x` works); the parser permits this only in statement position, and only when the then branch delimits itself — a block then-branch needs nothing after it, while an expression then-branch must be terminated by a `;` (`let mut x = 0; if (false) x = 1; x` works). When the condition is false the evaluator simply produces no value, leaving the previous statement's value intact. This mirrors Rust, where if-statements always have block bodies and if-expressions yield values.

### If-expression evaluation

When any present branch is a non-block expression, the if is an **if-expression**, validated with the usual rules (boolean condition, matching branch types), so `if (true) 1 else true` still reports a branch-type mismatch — and an if-expression must keep its else branch, because a skipped branch would leave it without a value. The evaluator handles both forms through one shared rule: it evaluates only the chosen branch, and a block branch yields its last statement's value when it has no trailing expression. An else-less if-statement whose condition is false produces no value — the evaluator treats "no branch ran" as a distinct outcome from "a branch produced a value", so the previous statement's value survives. Both if forms run through one internal rule (`evaluateIf`) whose result can mean "no value"; the condition is evaluated in exactly one place, and the statement loop only decides whether to keep the previous value.

## The parser

### Recursive descent, one function per level

The ideal parser has one function per precedence level, each calling the next tighter level:

```
parseProgram      -> parse stmt* expr? (shared by top level and block bodies; stops at EOF / ')' / '}')
parseLetStatement -> 'let' ['mut'] IDENT [':' (type_name | '[' type_name ';' INT ']')] '=' expression ';'
parseAssignStatement -> IDENT ('=' | '+=' | '-=' | '*=' | '/=') expression ';'
parseBlock        -> '{' stmt* expr? '}' (a statement when its body ends in ';', otherwise an expression)
parseIfExpression -> 'if' '(' expression ')' expression ['else' expression] (a statement when the then branch is a block and the else branch is absent or a block, or when the then branch is an expression and the else branch is absent; the else branch may be omitted only in statement position — a block then-branch needs nothing after it, an expression then-branch must end with ';')
parseWhileStatement -> 'while' '(' expression ')' body (body is a '{ ... }' block or one self-terminating statement, parsed by the shared parseStatement rule; the loop yields no value)
parseMatchExpression -> 'match' '(' expression ')' '{' case+ '}' (an expression; each case is 'case' (INT | TRUE | FALSE | '_') '=>' expression ';')
parseFnStatement    -> 'fn' IDENT '(' [param (',' param)*] ')' [':' type_name] '=>' expression ';' (each param is IDENT ':' type_name)
parseStructStatement -> 'struct' IDENT '{' field (',' field)* '}' (each field is ['mut'] IDENT ':' annotation; no runtime effect)
parseFieldAssignStatement -> IDENT ('.' IDENT)+ ('=' | '+=' | '-=' | '*=' | '/=') expression ';' (statement-only; a compound operator desugars to a FieldAssign whose value is a BinaryOp over the full access)
parseIndexAssignStatement -> postfix-index ('=' | '+=' | '-=' | '*=' | '/=') expression ';' (statement-only; the target is a postfix chain ending in '[' expr ']', peeled so `target[index]` is the full access; a compound operator desugars to an IndexAssign whose value is a BinaryOp over the full access)
parseOr           -> parse logical-or level (left-assoc ||), folding parseAnd
parseAnd          -> parse logical-and level (left-assoc &&), folding parseRelational
parseRelational   -> parse relational level (left-assoc < <= > >= == !=, plus 'is' followed by a type list — one or more of 'Int'/'Bool' separated by '|' — with the same left operand rule), folding parseNot
parseNot          -> parse unary-not level ('!' not | additive)
parseAdditive     -> parse additive level (left-assoc + / -), folding parseTerm
parseTerm         -> parse multiplicative level (left-assoc * /), folding parsePostfix
parsePostfix      -> parse postfix level (factor ('(' [expression (',' expression)*] ')')* '.' IDENT* '[' expression ']'*) — calls apply only to a bare name (a `var`), so `f(x)(y)` does not parse; field access applies to any expression — folding parseFactor
parseFactor       -> parse INT | TRUE | FALSE | '[' expression (',' expression)* ']' | IDENT ('=' expression)? | IDENT '{' field (',' field)* '}' (a struct literal) | 'this' '.' IDENT (a current-scope variable reference; desugars to a VarRef of the named variable) | IDENT '.' 'this' (a `NAME.this` scope expression naming the function whose running frame is snapshotted) | '-' factor | 'if' '(' expression ')' expression ['else' expression] (the else branch is required in expression position) | 'match' '(' expression ')' '{' case+ '}' | a grouped parseExpression delimited by `( )` or a block
```

### Precedence and associativity

Logical operators sit at the lowest precedence, with `&&` binding tighter than `||`: `a || b && c` parses as `a || (b && c)`, matching C/JS/Rust. Comparisons sit between arithmetic and the logical levels: `1 < 2 + 3` parses as `1 < (2 + 3)`, and `1 < 2 || 3 > 4` parses as `(1 < 2) || (3 > 4)`. Unary not sits between comparisons and arithmetic: `!1 < 2` parses as `(!1) < 2`, and `!(1 < 2)` groups explicitly. Indexing binds tighter than every binary operator: `a[0] * 2` parses as `(a[0]) * 2`. Every binary level is left-associative, so `1 < 2 < 3` parses as `(1 < 2) < 3` — a type mismatch at validation, not a chained comparison.

### Grouping delimiters

Grouping accepts either delimiter pair. The parser validates that each closer matches its opener — `)` closes `(`, `}` closes `{` — so `( 2 + 3 }` is rejected rather than silently accepted. Adding a third delimiter pair is a few new lexer tokens plus a branch in `parseFactor`.

### Extending the grammar

This is the industry-standard structure for a small interpreter. It generalizes cleanly: a new operator at an existing level is a new token plus a new case in that level's loop; a new precedence level is a new function between two existing ones. The mutual recursion is local to `src/parser/` and bounded by grammar depth, so it does not create cross-file cycles.

### Parser file organization

The parser's rules are split across files inside the directory along the grammar's own seams: `index.ts` keeps the entry point (`parse`, `parseProgram`, `parseBlock`) and wires the pieces together; `statements.ts` holds the statement rules (`parseStatement`, `parseLetStatement`, `parseAssignStatement`, `parseWhileStatement`, `parseIfExpression`, `parseMatchExpression`, `parseMatchPattern`, `parseFnStatement`, `parseStructStatement`, `parseTypeAnnotation`, `isStatementBlock`); `field-assign.ts` holds the field-assignment statement rule (`isFieldAssignStart`, `parseFieldAssignStatement`) — a statement kind whose lookahead needs the whole token chain, so it lives in its own file rather than inline in `statements.ts`; `expressions.ts` holds the precedence chain (`parseOr` down to `parseTerm`, plus `parsePostfix`); and `factor.ts` holds `parseFactor`, `parseStructLiteral`, and the shared helpers (`peek`, `advance`, `peekAt`, `tokenValue`, `describeToken`, `compoundOp`, `comparisonOp`). The only cross-file cycle is `parseFactor` calling `parseOr` for grouped expressions — it is broken by passing `parseOr` into `parseFactor` as a parameter (and `parseFactor` into `parseTerm`), never by importing it, keeping the dependency direction one-way. Every rule receives the rules it needs as parameters, so no rule file imports another rule file: `factor.ts` depends on nothing but the leaves, `expressions.ts` on `factor.ts`, `statements.ts` on `factor.ts` and `field-assign.ts`, and `index.ts` on all three. A new grammar feature lands in the file that owns its seam — a new precedence level in `expressions.ts`, a new statement kind in `statements.ts`, a new atomic form in `factor.ts` — and the wiring in `index.ts` grows by one line per new rule.

## Validation

Validation lives in `src/validate/`, between parse and evaluate. It walks the AST with a validation context — an object bundling the local binding table (`Map<string, BindingInfo>` mapping names to inferred type and mutability), the root binding table that `global.this` resolves against, the function-signature, struct, and namespace tables, and the expression rule — threaded through every call. It resolves every variable reference and assignment target against the in-scope bindings, infers every expression's type, and enforces type rules statically: arithmetic and unary minus take integers, the logical operators (`||`, `&&`, `!`) take booleans, comparisons follow their per-operator rule, an if-expression takes a boolean condition and two branches of one shared type (an if-statement with a block then branch and an absent or block else branch, or an expression then branch with no else, instead requires only a boolean condition), a while loop takes a boolean condition and validates its body, a match takes patterns that name values of the subject's type, is exhaustive over that type, and has arm bodies of one shared type, an `is` check resolves against the operand's inferred type (storing the answer in the node's `resolved` flag — the one place validation writes back into the AST, since the evaluator must read the statically decided result), a let annotation requires the initializer's inferred type to match the declared type, and an assignment writes a value of the same type into its target. Each diagnostic is positioned at the offending node. It never computes values: `1 / 0` passes validation and fails only when evaluated.

### Static name resolution

Because name resolution is static, the validator also catches forward references (`x + 1; let x = 1`) that an interpreter-only check would miss. Once closures exist, this pass is where name resolution must live anyway; it is the home for future static checks (duplicate bindings, unused names) without touching the evaluator. A `this.NAME` reference desugars to a plain `VarRef(NAME)` at parse time, so it resolves through this same pass — no separate rule exists for it.

### The global scope resolves against the root table

A `global.this.NAME` reference carries a `global` flag from parse time and resolves against the root binding table instead of the local one, ignoring any inner binding that shadows the name; a bare `global.this` snapshots only the root table as a `global_scope` type. The root table is created once in `validate` and threaded down with the local table, mirroring the evaluator's `root` environment pointer. Because validation walks statements in order, a function body validated before a later top-level `let` cannot see that binding through `global.this` — the same forward-reference restriction as any other name, matching Tuff's model where only functions, structs, and namespace members are pre-registered.

### Types compare structurally

The inferred-type vocabulary mixes five shapes: primitives are strings (`"int"`, `"bool"`), while an array, a struct, a scope, and a named-function scope are object shapes (`{ kind: "array"; element; length? }`, `{ kind: "struct"; name }`, `{ kind: "scope"; bindings }`, and `{ kind: "fn_scope"; fnName }`). Two array types with the same element type are distinct objects, so no type comparison may use `===`/`!==` on whole types — every site that asks "are these two types the same?" goes through the one structural helper (`typesEqual`, which recurses into array elements, compares structs by name, compares scopes by their captured binding table, and compares `fn_scope`s by function name), and every site that renders a type for diagnostics goes through the one formatter (`formatType`). Identity comparison remains valid only when one side is a known primitive literal (`type !== "int"`), because a string can never be an object shape. A new composite type (a function type, a tuple) must be born into this convention: give it a `kind` tag, extend the `isArrayType`/`isStructType`-style narrowing, `typesEqual`, and `formatType` in the same change, or the first `!==` someone writes against it will silently reject equal types.

### Type identity versus satisfaction

Two helpers answer two different questions: `typesEqual` asks "are these two types identical?" (strict — declared array lengths must agree exactly) and is used by every identity site (branch agreement, assignment targets, comparison operands, array-element homogeneity); `typesSatisfy` asks "does this initializer satisfy that annotation?" and is used only by the let-annotation check, where a missing length on the actual side is a wildcard that matches any declared length.

### Namespace resolution

A `namespace` statement validates its members in place: function bodies validate with the parameters bound and an empty local table (a member sees no enclosing locals), constant initializers validate as ordinary expressions, and nested namespaces recurse. Registration happens in two places: the pre-pass registers every namespaced function signature and struct definition under its joined key (`Foo::get`, `A::B::Point`) before any statement is validated, so recursion and forward references work inside namespaces exactly as at the top level; constants register when their literal initializer is validated. A `QualifiedRef` resolves by joining its path into one key and probing the namespace table first, then the struct table (a struct member yields the struct type under its joined key). A qualified call checks its arguments against the registered parameter list like any other call. The ideal home for this rule is its own file (`src/validate/namespaces.ts`) receiving `validateExpression` as a parameter, matching the field-assign and index-assign pattern, so the main validation file stays under the line limit.

### Short-circuiting operators

**Validation walks both sides of a short-circuiting operator.** The evaluator never evaluates the right side of `a || b` when `a` is true, but the validator resolves names in both sides unconditionally — `true || abc` fails validation with "undefined variable" before evaluation runs. This is deliberate: static analysis cannot know which branches will execute, and reporting a name error on dead code is still correct (the name is undefined regardless). The same rule extends to if-expressions: the validator checks the condition and both branches even though the evaluator runs only the chosen one. If the language ever gains control flow where a branch is provably unreachable, the validator may skip it — but until then, walk everything.

## Evaluation

Evaluation lives in `src/evaluator/`, separate from the lex → parse → validate orchestration in `interpreter.ts`. The evaluator walks the AST with an explicit environment parameter threaded through every call. An environment is a scope: a map from names to bindings (each carrying a value and its mutability flag) plus an optional parent scope. Name resolution walks the chain outward, so a function call binds its arguments in a fresh scope whose parent is the closure's captured environment — parameters shadow captured bindings, and a reassignment of a captured mutable name lands in the scope that declared it. Because the validator has already enforced every type rule, the evaluator reports only runtime failures — division by zero, an out-of-bounds array index, and a call whose target does not hold a function value today — each positioned at the offending node.

### Values carry types statically

Every expression has a type inferred by the validator: an integer, a boolean, an array, a struct, or a function. A suffixed literal carries its width (`3U8` is `u8`); arithmetic and ordering comparisons widen their operands to the narrowest type that holds both, erroring if none exists (`3U64 + 3I64`), while equality accepts any. Unary minus keeps a signed width but rejects an unsigned one. Booleans evaluate to 1 and 0 but are tracked as `bool`, so arithmetic, unary minus, and logical operators reject them; comparisons follow their operator rule; assignments refuse cross-type writes. An array literal must be homogeneous and its elements cannot be arrays; indexing needs an array target and an integer offset. A function definition is checked with its parameters bound, and its body's type must satisfy the declared return type (`fn f() : Bool => 1`); a call must pass an argument per parameter, each of the right type (`add(1, true)`). Signatures and struct fields are collected in a pre-pass, so recursion and forward references resolve in any order. A struct literal must name every field once (any order), each of the right type, and a field access needs a struct target and a known field. A field assignment also requires the chain's root binding to be `let mut` and the written field to be declared `mut`; an index assignment requires the root binding to be `let mut`, an integer index, and a value matching the element type. All surface as `validate` diagnostics. The public API returns a `Value` — a number, a number array, or a struct.

### Namespaces register members as bindings

A `namespace` statement registers each member in the environment under its joined key (`Foo::get`, `A::B::x`), recursing into nested namespaces; function members become ordinary closures capturing the current environment, constant members their literal values, and struct members nothing at runtime (their meaning lives entirely in the validator's tables). A `QualifiedRef` reads its joined key through the normal environment lookup, so a qualified reference behaves exactly like a plain variable read once registration has run. The ideal evaluator keeps this registration in its own rule file rather than inline in the statement dispatch, mirroring the validator's split.

### Structs evaluate to field records

A struct definition is a no-op at runtime — its meaning lives entirely in the validator's struct table. A struct literal builds a record mapping field names to their evaluated values; a field access reads from that record. Because the validator has already checked every field name and type, the evaluator's field lookup is a plain map read with a defensive guard for consumers who bypass validation. A field assignment evaluates the right-hand side, walks the target chain to the record holding the field, and stores the value in that record's map — the same record a later read sees. Structs have no identity beyond their fields: two literals with the same fields are indistinguishable, and there is no equality operator yet.

### Scope snapshots capture their bindings

A bare `this` evaluates to a snapshot of the bindings in scope — every parameter, outer variable, and local, nearest scope winning — as a record mapping names to values. A self-typed function (`fn Stub() : Stub`) returns one, and a field access on the result reads back from the snapshot's own captured table rather than the surrounding scope, so `Stub().x` resolves `x` even when `x` was declared only inside the body. The validator enforces the same rule statically: a scope type carries its captured binding table, and a field read against a scope target must name a binding in that table. A bare `global.this` snapshots only the top-level bindings into a `global_scope` value, and `global.this.NAME` reads or writes the live top-level binding through the environment's `root` pointer — so unlike a frozen `this` snapshot, it reflects reassignments made after the snapshot was taken. A qualified `NAME.this` snapshots the named function's *running frame* instead of the current scope: each call's environment carries the called function's name, and `NAME.this` walks the environment chain from the current scope outward for a matching frame, erroring when none is found. Because a nested function captures its enclosing function's environment by reference, this one walk covers both a directly-running frame and a frame reached through a closure chain (a method called after its constructor returned). The validator types it as an open-ended `fn_scope` (named by the function), so any field read through it passes validation and resolves against the frame at runtime; a function's return check accepts either a bare `this` or a `fn_scope` naming the annotated function.

### Logical operators short-circuit

`a || b` evaluates `a` first; when `a` is true, `b` is never evaluated (`true || 1 / 0` succeeds). `a && b` likewise skips `b` when `a` is false (`false && 1 / 0` succeeds). Both results are always booleans. The type-mismatch diagnostic is direction-aware: a bool expected where an int was found reads differently from an int expected where a bool was found, so each error names the rule that was broken.

### If-expressions evaluate only the chosen branch

The condition is evaluated first; when it is true, only the then branch runs, and when it is false, only the else branch runs (`if (true) 1 else 1 / 0` succeeds). This is the first value-dependent control flow in the language, and it is what makes the validator's unconditional walk of both branches (above) a deliberate divergence from the evaluator's behavior.

### While loops

`while (condition) body` re-evaluates the condition before every iteration and runs the body only while it is true; a false condition on entry means the body never runs. The body is a single statement — a `{ ... }` block or one self-terminating statement (a let, assignment, if-statement, or nested while), parsed by the same dispatch the statement loop uses. Like an if-statement, a while loop produces no value, so it never overwrites the previous statement's value and the program's value comes from a trailing expression. The condition must be a boolean (validated statically); the loop itself has no value type. There is no iteration cap: a condition that stays true loops forever, like real languages at this scale.

### Type checks read their precomputed answer

The validator has already decided the check from the operand's static type; the evaluator evaluates the operand (so its own errors still surface) and then reports the node's `resolved` flag as 1 or 0. A parsed-but-unvalidated node carries `resolved: false`, so driving `parse` + `evaluateProgram` directly bypasses the check's meaning — the same class of defensive gap as the evaluator's re-checked assignment rule.

### Match expressions evaluate only the first matching arm

The subject is evaluated once, then each pattern is compared in order; the first matching arm's body is evaluated and its value is the match's value (`match (x) { case 1 => 1 / 0; case _ => 2; }` succeeds when `x` is not 1). A literal pattern matches by equality (booleans compare as 1/0); the `_` wildcard matches anything. Because validation rejects non-exhaustive matches, some arm always matches — the evaluator's "no match case matched" diagnostic is unreachable through the public pipeline and exists only for consumers who bypass validation.

### Mutability is enforced at validation time

A `let` statement binds with its own `mutable` flag; redeclaration replaces the binding wholesale, so the new flag wins. The validator checks that every assignment target is defined and mutable before any code runs. The evaluator re-checks the same rule at store time — the two checks must stay in sync, and consolidating them into one shared helper is the obvious cleanup if either branch ever changes.

## Potential Problems

### Grouping delimiters are interchangeable but unscoped

`( { 1 } )` parses because each closer only needs to match its own opener, not the nesting order. Acceptable while grouping is the only use of the delimiters; if braces ever gain a distinct meaning beyond blocks (object literals, map literals), the parser must track a delimiter stack instead of matching openers to closers pairwise.

### The defined-and-mutable rule is implemented twice

Once in `src/validate/` (statically) and once in `src/evaluator/` (at store time). The evaluator's copies are defensive: they fire only when a consumer drives `parse` + `evaluateProgram` directly, bypassing `validate`. They must stay in sync with the validator's wording and rules; consolidating them into one shared helper is the obvious cleanup if either branch ever changes.

### Shadowing and redefinition are silently allowed

`let x = 1; let x = 2; x` binds twice and uses the second binding; a block can shadow an outer name. Deliberate for now (like most languages' block scoping), but worth a lint-style warning before the language grows further.

### Blocks do not create a scope

A block statement's bindings leak into the enclosing body (`{ let a = 1; let b = 2; } a + b` works), because both `validateProgram` and `evaluateProgram` recurse into a block with the same binding table rather than a fresh one. This is deliberate today — it makes block statements useful as grouping without losing names — but it diverges from the block-scoping convention of most languages and from the "visible to its tail and to later statements, and nothing else" reading of the AST section. If block scoping ever becomes a language feature, both passes must switch to a fresh table (or a saved/restored snapshot) at the same time, or validation and evaluation will disagree on which names exist after a block.

### An empty block expression reports "empty program has no value"

`{ }` used as an expression fails validation with the top-level empty-program diagnostic, positioned at the block's own position (the block node carries it). The wording is shared with the true top-level empty program; a dedicated "empty block has no value" message would make the two cases distinguishable.

### A mixed-branch if requires a value-producing block branch

Because any non-block branch forces if-expression mode, `if (c) { x = 1; } else 2` requires the block branch to be a value-producing block expression; a valueless block branch fails with the dedicated "if-expression branch has no value" diagnostic at the block's position. The invariant _in if-expression mode every branch must yield a value_ is enforced in the validator's if-statement path before `validateExpression` runs, so the rule stays visible next to the branch-shape disambiguation rather than buried in the generic empty-program check.

### The empty-program diagnostic points at position 0

`interpretTuff("")` reports "empty program has no value" at position 0, which is correct but imprecise for whitespace-only input; the validation stage is the natural home for pointing at the true end of source.

### Keywords collide with identifiers

`let`, `mut`, `fn`, `struct`, `if`, `else`, `while`, `match`, `case`, `is`, `true`, and `false` cannot be used as variable names (`let mut = 1` is a parse error). If more keywords are added, the lexer's keyword table must stay in sync with the parser's expectations. The primitive type names (`Int`, `Bool`, and the eight width names) are the one exception to the keyword rule: they are not lexed as keywords and remain valid variable names, because the parser recognizes them by value only in the type-name positions — the list after `is`, the annotation after a let statement's `:`, and the field types inside a struct definition.

### The array-length wildcard is confined to typesSatisfy

An inferred array literal has no length, so the let-annotation check uses `typesSatisfy`, which treats a missing length on the actual side as a wildcard matching any declared length (two declared lengths must agree); this is what makes `let a : [Int; 3] = [1, 2, 3]` pass. Every other comparison site uses strict `typesEqual`, so a branch of `array<int, 3>` against `array<int, 4>` and a reassignment of a `[Int; 3]` binding to a longer literal are both rejected at validation rather than leaking through. The optional `length` field remains because the index-target diagnostic placeholder renders `array<int>` (a locked test depends on that rendering), so the field cannot be made required without changing that message. If array types ever gain operations where length matters structurally (slicing, concatenation, fixed-size tuples), give inferred literals their actual length and drop the wildcard entirely.

### Scope snapshots freeze their bindings at capture time

A `ScopeType` carries the binding table its snapshot was taken from. That table is the *live* one — blocks share their enclosing scope, so a later `let` would mutate the very table a stored snapshot references — so the validator copies it (`new Map(bindings)`) when a bare `this` is validated, and the evaluator does the same via `envSnapshot`. Two scope types therefore compare by *content* (same names, each with an identical type), not by table identity: a snapshot still matches the table it was taken from even after that table grows, and two snapshots of one table compare unequal once their captured contents diverge. This keeps the validator and evaluator in agreement — `let x = 1; let s = this; let y = 2; s.y` is rejected at validation rather than crashing at evaluation. A self-typed function's return check uses the looser "contains" relation: the body's snapshot captures the parameters plus any locals it declares, so it satisfies the declared parameter table without matching it exactly — or the body may return a `NAME.this` naming itself, which the check accepts directly. The function pre-pass registers a self return type as the open-ended `fn_scope` (the body's locals are unknown at that point), so a forward call already sees the right shape before the definition's own statement is validated.

### Qualified names are spelled two ways

A qualified name travels as a path array in the AST (`["Foo", "get"]`) but as a joined key (`Foo::get`) in the validator's tables and the evaluator's environment. Today the join is derived ad hoc in several places — the parser joins annotation names, the validator joins `QualifiedRef` paths and builds struct keys, and the evaluator joins again for environment lookups — so a change to the spelling (a different separator, or a deeper resolution scheme) must touch every site. The ideal design keeps the path array as the single representation and derives the joined key through one shared helper in a leaf module used by every stage; the two-table split (namespace members in the namespace table, struct members in the struct table) compounds this, because a qualified reference probes both tables under the same key, and a future member kind (type aliases, enums) would need a third probe or a merged table.

### The wildcard is a token, not an identifier

A lone `_` (not followed by an identifier character) lexes as `WILDCARD` and is usable only as a match pattern; `_x`, `x_`, and `_` inside a longer identifier remain ordinary `IDENT`s, so `let _x = 1; _x` works while `let _ = 1` is a parse error. If `_` ever becomes a valid variable name, the lexer's lookahead split must change and every existing use of `_` as a pattern would need a different spelling.

## Security

- The interpreter operates on untrusted string input. The lexer rejects any input that does not match the grammar; it never evaluates arbitrary code.
- No `eval`, `Function`, or dynamic code execution. The parser builds a data structure (AST); the evaluator walks it.
- Integer overflow: `Number` is a 64-bit float. Acceptable for a calculator-style tool; if Tuff ever needs arbitrary-precision integers, switch to `BigInt` at the lexer boundary.
- Unbounded input: the lexer and parser are both single-pass O(n). A pathologically long source is bounded only by memory; if Tuff is ever exposed to untrusted bulk input, cap source length at the `interpretTuff` boundary.

## Performance

- The interpreter is called on short strings (a few characters to a few hundred). No performance concern at this scale.
- The lexer's single-pass scan, the parser's recursive-descent walk, and the evaluator's tree walk are all O(n) in source length. No optimization is needed until profiling shows otherwise.
- The statement-block lookahead (`isStatementBlock`) scans forward from each `{` to its matching `}` while tracking brace depth, so a run of nested block statements is O(n²) in the number of braces. Irrelevant at Tuff's input scale; revisit only if sources grow large enough for profiling to show it.

## Future Work

### Near-term cleanups

1. **Consolidate the defined-and-mutable rule into one shared helper.** The rule (target is declared, mutable, and of the same type as the assigned value) is implemented in `src/validate/` and re-implemented defensively in `src/evaluator/`; the two copies must stay in sync. A single helper in a leaf module (or in `errors.ts`) used by both stages removes the duplication while keeping the evaluator safe for consumers who bypass validation.
2. **Track a delimiter stack in the parser** if braces ever gain a second meaning (object/map literals), replacing pairwise opener→closer matching.
3. **Cap source length at the `interpretTuff` boundary** for untrusted bulk input.
4. **Derive every qualified key through one shared helper.** The joined key (`Foo::get`) is currently re-derived ad hoc in the parser (annotation names), the validator (qualified refs, calls, struct literals), and the evaluator (environment lookups). A single `joinPath`/`qualifiedKey` helper in a leaf module (or `ast.ts`, next to the other shared vocabularies) used by every stage makes the spelling one edit and keeps the path array as the sole representation.

### Larger design decisions

5. **Consider `BigInt` at the lexer boundary** if Tuff ever needs arbitrary-precision integers; today's `Number` values are 64-bit floats.
5. **Point the empty-block diagnostic at the block.** An empty block expression (`{ }`) currently fails with the top-level "empty program has no value" diagnostic at position 0; the block node already carries a position that should be used instead.
6. **Decide block scoping as a language feature.** Today a block shares its enclosing scope (bindings leak out). If block scoping is wanted, switch both `validateProgram` and `evaluateProgram` to a fresh binding table per block in the same change, and update the AST section's scoping sentence accordingly.
7. **Split the remaining stage directories into internal rule files.** `src/parser/` is already split along its grammar seams (`factor.ts`, `expressions.ts`, `statements.ts`). `src/validate/` and `src/evaluator/` are still single `index.ts` files; when a stage's rules outgrow one file (a new expression family, a new check group, a new value-dependent construct), split it into internal rule files — expression checks, statement checks, assignment/comparison rules; program walk, expression walk, control flow — keeping the `index.ts` re-export as the stage's only public face.
8. **Give structs equality.** Field mutation landed (`pt.x = 1` writes through a chain of accesses, gated on both the binding's and the field's `mut` flags); what remains is an equality operator. Two literals with the same fields are indistinguishable but cannot be compared. The evaluator's struct record (a name→value map) is the natural home for it.
