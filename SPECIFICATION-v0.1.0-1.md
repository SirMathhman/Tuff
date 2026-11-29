# System Specification: Tuff (Programming Language)

**Version:** 0.1.0
**Date:** 2026-11-28
**Builds on:** N/A

The key words "MUST", "MUST NOT", "SHOULD", "SHOULD NOT", and "MAY" are used as in RFC 2119. Rules carry identifiers in square brackets (for example `[LEX-3]`). Section 9 holds at least one accepted and one rejected example for every rule group.

---

## 1. Purpose and Scope

### 1.1 Purpose

Tuff is a memory-safe systems programming language. It combines:

| Source | Contribution to Tuff |
|---|---|
| C | Simple data model, `extern struct` C layout, C-style operator precedence, FFI |
| Rust | Ownership, moves, shared-XOR-mutable borrows, traits, monomorphized generics |
| Lean | Refinement types and full dependent types, totality checking |
| Kotlin | Extension functions (any function whose first parameter is `this`), `expect`/`actual` |
| TypeScript | Union types, flow narrowing, singleton (literal) types, arrow-style lambdas |

Its defining property is **memory safety without a garbage collector**. Memory-safety and arithmetic-safety obligations are discharged at compile time by a built-in flow-fact solver rather than by runtime checks.

### 1.2 Scope

This specification defines:

1. Lexical structure and grammar (syntax).
2. The static semantics: name resolution, the type system, refinement and dependent types, ownership and borrowing, linearity, totality and purity, and the diagnostics a conforming checker emits.
3. The dynamic semantics: what every construct does at run time, plus data layout where it is specified.
4. The core items the language itself knows about: `Type`, `Never`, `Void`, `Origin`, `SizeOf`, `AlignOf`, and the language traits.

The following are **out of scope**: the compiler or interpreter itself, its command-line interface, code generation, linking, the standard library (for example `Box`, `Alloc`, `Arc`, `String`, `ArrayList`), concurrency, and asynchronous programming.

### 1.3 Stakeholders

- **Language author (sole user):** writes programs in Tuff, and is the only intended user in 0.1.0.
- **Implementer:** builds a checker or compiler from this document alone.

### 1.4 Success Criteria

- An implementer can build a conforming checker from this document without consulting the author.
- Two conforming implementations, given the same input and the same fuel configuration, accept or reject the same programs (§5 notes the fuel caveat).
- Every rule group in §3 has at least one accepted and one rejected example program, with the expected diagnostic code (§9).

---

## 2. Domain Model

### 2.1 Entities

| Entity | Attributes | States |
|---|---|---|
| **Source file** | Path, UTF-8 text, source set (`common` or a platform) | Valid / invalid UTF-8 |
| **Module** | Module path (`a::b`), declarations, `in` parameters, `out` exports | Unloaded, executing, executed (per instance) |
| **Module instance** | Module, `in` argument values | Created, initialized |
| **Declaration** | Kind (`let`, `fn`, `struct`, `type`, `trait`, `satisfies`, import, extern import), name, modifiers (`out`, `in`, `extern`, `expect`, `actual`, `unsafe`) | Declared, resolved, checked |
| **Binding** | Name, mutability, type, origin set, facts | Uninitialized, live, moved, consumed, out of scope |
| **Type** | Kind (primitive, struct, union, array, slice, tuple, borrow, function pointer, closure, trait object, singleton, refinement, `Type`, `Never`, `Origin`) | Normalized / unnormalized |
| **Trait** | Name, generic params, method signatures | Declared |
| **Satisfaction** | Trait, satisfying type, method mapping | Declared, verified |
| **Fact** | Logical formula over terms | Live, decayed |
| **Obligation** | Formula to prove, kind (refinement, overflow, bounds, div-by-zero, signed-div, shift, cast), source span | Pending, proven, unproven, budget-exhausted |
| **Diagnostic** | Code, severity, what/where/why/fix, notes | Emitted |

### 2.2 Relationships

- A **source file** is exactly one **module**. A module MAY have many **instances**, one per distinct `in` argument set (§3.3.13).
- A **binding** whose type is a borrow has an **origin**: the binding (or `global`, or an `Origin` parameter) it borrows from.
- A **satisfaction** links exactly one trait instantiation to exactly one type. At most one satisfaction may exist per (trait instantiation, type) pair in a program.
- **Facts** mention bindings. Mutating a binding decays every fact that mentions it.
- An `expect` declaration in `common` relates to exactly one `actual` declaration in each platform source set.

### 2.3 State Transitions

**Binding (ownership).**
`uninitialized → live` (initialization) · `live → moved` (by-value use of a non-Copy value) · `moved → live` (reassignment of a `let mut` binding) · `live → consumed` (a linear value passed to a consumer) · `live → out of scope` (end of block). Using a binding that is not `live` is an error (`O0001`, `N0009`). A linear binding reaching end of scope in state `live` is an error (`O0002`).

**Borrow.** It is created by `&x` / `&mut x` (or auto-borrow) and ends at its last use (non-lexical). While a `*mut` borrow of a place is live, no other borrow of or access to that place is allowed. While a shared borrow is live, the place MUST NOT be mutated or mutably borrowed.

**Fact.** A fact becomes live when a guard, assignment, or refined binding introduces it. It decays (is removed) when a binding it mentions is assigned, mutably borrowed, or (for globals) possibly mutated by a call. It also decays at a loop head for loop-mutated bindings (§3.3.7).

**Module instance.** `created → executing → initialized`. Re-entering a module whose instance is `executing` is impossible because import cycles are rejected (`N0005`).

---

## 3. Functional Requirements

### 3.1 User Actions (Program Inputs)

The "user actions" of a language specification are the program constructs a programmer writes. A conforming implementation's input is:

| Input | Required | Description |
|---|---|---|
| Source root | Yes | Directory containing source sets |
| Platform name | Yes | Selects the platform source set (§3.3.14) |
| Entry module path | Yes | Module whose top-level code is the program |
| Fuel configuration | No | Overrides of evaluation and solver budgets (§3.3.9) |
| Warning levels | No | Per-code `allow` / `warn` / `deny` (§4.3) |
| Output format | No | `text` (default) or `json` diagnostics (§4.1) |

The mechanism for supplying these inputs is implementation-defined.

#### 3.1.1 Lexical structure

- `[LEX-1]` Source files MUST be valid UTF-8 and SHOULD use the extension `.tuff`. Invalid UTF-8 is `L0001`.
- `[LEX-2]` Line breaks are LF, CRLF, or CR. Each counts as one line break.
- `[LEX-3]` Comments: `//` to end of line, and `/* ... */` block comments, which **nest**. An unterminated block comment is `L0002`.
- `[LEX-4]` Identifiers are ASCII: `[A-Za-z_][A-Za-z0-9_]*`, excluding keywords. No naming convention is enforced.
- `[LEX-5]` Keywords (reserved): `let mut fn struct type trait satisfies as if else while loop break continue return match case is in out extern expect actual unsafe then this This true false global Type Never Void Origin`.
- `[LEX-6]` Integer literals: decimal, `0x` hex, `0b` binary, `0o` octal. `_` may appear between digits. An optional type suffix is one of `I8 I16 I32 I64 ISize U8 U16 U32 U64 USize` (for example `5I32`, `0xFFU8`). A suffixed literal out of range for its suffix type is `L0006`. Invalid digits or suffixes are `L0005`.
- `[LEX-7]` Float literals: `digits.digits`, optional exponent `e`/`E` with optional sign, and optional suffix `F32`/`F64` (for example `1.5`, `2e10`, `1.0F32`). An integer literal with a `F32`/`F64` suffix is a float.
- `[LEX-8]` Char literals: `'a'`, holding exactly one Unicode scalar value.
- `[LEX-9]` String literals: `"..."` is a `*global Str`. `c"..."` is a `*global CStr`, where the implementation appends a NUL byte and an embedded `\0` is `L0004`.
- `[LEX-10]` Escapes in char and string literals: `\n \t \r \0 \\ \" \'`, `\xHH` (HH ≤ 7F), and `\u{H...}` (1–6 hex digits naming a Unicode scalar value). Any other escape is `L0004`. Unterminated literals are `L0003`. Any character not valid in any token is `L0007`.
- `[LEX-11]` The punctuators are `( ) [ ] { } , ; : :: . => = + - * / % & | ^ ! ~ < > <= >= == != && || << >>`. (`~` is reserved and unused.)

#### 3.1.2 Grammar

EBNF: `{x}` means zero or more, `[x]` optional, `|` alternation, `"t"` terminal.

```ebnf
file           = { top_level } [ expr ] ;                 (* trailing tail expression: entry file only *)
top_level      = { modifier } declaration | statement ;
modifier       = "out" | "in" | "extern" | "expect" | "actual" | "unsafe" ;

declaration    = let_decl | fn_decl | struct_decl | type_decl | trait_decl
               | satisfies_decl | import_decl | extern_import ;

let_decl       = "let" [ "mut" ] pattern [ ":" type ] [ "=" expr ] ";" ;
fn_decl        = "fn" IDENT [ gparams ] "(" [ param { "," param } [ "," ] ] ")" ":" type
                 ( "=>" expr ";" | ";" ) ;
param          = ( IDENT | "this" ) ":" type ;
gparams        = "[" gparam { "," gparam } [ "," ] "]" ;
gparam         = IDENT [ ":" ( bound | type ) ] ;
bound          = path [ gargs ] { "&" path [ gargs ] } ;
gargs          = "[" type_or_expr { "," type_or_expr } [ "," ] "]" ;

struct_decl    = [ "extern" ] "struct" IDENT [ gparams ]
                 "{" [ field { "," field } [ "," ] ] "}" [ "then" path ] [ ";" ] ;
field          = IDENT ":" type ;
type_decl      = "type" IDENT [ gparams ] "=" type [ "then" path ] ";" ;
trait_decl     = "trait" IDENT [ gparams ] "{" { fn_decl } "}" ;
satisfies_decl = "trait" path [ gargs ] "satisfies" type
                 [ "as" "{" IDENT ":" path { "," IDENT ":" path } [ "," ] "}" ] ";" ;
import_decl    = "let" "{" import_item { "," import_item } [ "," ] "}" "=" path
                 [ "{" in_arg { "," in_arg } [ "," ] "}" ] ";" ;
import_item    = IDENT [ "as" IDENT ] ;
in_arg         = IDENT ":" expr ;
extern_import  = "extern" "let" "{" import_item { "," import_item } "}" "=" "extern" IDENT ";" ;

statement      = let_decl | assign ";" | expr ";" | block_like_expr ;
assign         = place "=" expr ;
place          = IDENT | "*" unary | place "." IDENT | place "." INT ;

block          = "{" { statement } [ expr ] "}" ;
expr           = lambda | if_expr | match_expr | while_expr | loop_expr | unsafe_expr
               | "return" [ expr ] | "break" [ expr ] | "continue" | binary ;
if_expr        = "if" "(" expr ")" expr [ "else" expr ] ;
while_expr     = "while" "(" expr ")" expr ;
loop_expr      = "loop" block ;
unsafe_expr    = "unsafe" block ;
match_expr     = "match" "(" expr ")" "{" { "case" pattern [ "if" "(" expr ")" ] "=>" expr ";" } "}" ;
lambda         = "(" [ lparam { "," lparam } ] ")" [ ":" type ] "=>" expr ;
lparam         = IDENT [ ":" type ] ;
binary         = unary { binop unary } ;                  (* precedence in [SYN-5] *)
unary          = { "-" | "!" | "*" | "&" [ "mut" ] } postfix ;
postfix        = primary { "(" [ args ] ")" | "." IDENT | "." INT | gargs | "as" type | "is" type } ;
primary        = literal | path | "this" | "(" ")" | "(" expr ")" | "(" expr "," [ expr { "," expr } ] ")"
               | "[" [ expr { "," expr } ] "]" | "[" expr ";" expr "]"
               | struct_lit | block ;
struct_lit     = path [ gargs ] "{" [ finit { "," finit } [ "," ] ] "}" ;
finit          = IDENT [ ":" expr ] ;
path           = IDENT { "::" IDENT } ;

pattern        = "_" | literal | IDENT | path [ gargs ] [ "{" fpat { "," fpat } [ "," ] "}" ]
               | "(" pattern { "," pattern } ")" | "(" type ")" ;
fpat           = IDENT [ ":" pattern ] ;

type           = union_t ;
union_t        = refined_t { "|" refined_t } ;
refined_t      = type_primary [ pred_tail ] | value_expr ;   (* see [TYP-3], [REF-1] *)
type_primary   = path [ gargs ] | prim | "Type" | "Never" | "Void" | "Origin"
               | "[" type ";" expr "]" | "[" type "]" | "(" type ")" | "(" type "," type { "," type } ")"
               | "(" [ type { "," type } ] ")" "=>" type
               | "*" [ IDENT ] [ "mut" ] type ;            (* borrow / pointer; IDENT = origin *)
```

- `[SYN-1]` Semicolons are required after every statement except block-like expression statements (`if`, `match`, `while`, `loop`, `unsafe`, block) whose value is Void. A block's final expression without `;` is the block's value; a block without one has value `()` of type `Void`.
- `[SYN-2]` Conditions of `if` and `while`, and the scrutinee of `match`, MUST be parenthesized (`P0002`). Branch bodies are any expression, so braces are optional. `else` binds to the nearest unmatched `if`.
- `[SYN-3]` All function bodies use `=>`. A body-less `fn` declaration (ending in `;`) is allowed only with `extern`, `expect`, `in`, or inside a `trait` (`P0003` otherwise).
- `[SYN-4]` Generic parameters and arguments use square brackets. `x[...]` is never indexing; Tuff has no indexing operator. `foo[I32]` is an explicit instantiation and may be used as a value, for example `let f : *() => I32 = zero[I32];`.
- `[SYN-5]` Binary operator precedence, from highest to lowest (all left-associative except comparison, which is non-associative):
  1. postfix: call, `.field`, `.method()`, `[..]` generic args, `as`, `is`
  2. prefix: `-`, `!`, `*` (deref), `&`, `&mut`
  3. `*` `/` `%`
  4. `+` `-`
  5. `<<` `>>`
  6. `&`
  7. `^`
  8. `|`
  9. `==` `!=` `<` `<=` `>` `>=`
  10. `&&`
  11. `||`

  `!` on integers is bitwise NOT, and on Bool is logical NOT. `a < b < c` is `P0001`.
- `[SYN-6]` `is` takes a type operand that extends as far as possible. To combine a refinement test with other operators, parenthesize the type: `x is (I32 > 0) && y`.
- `[SYN-7]` An import (`let { ... } = path ...;`) is a declaration whose right-hand path resolves to a module (§3.3.13). A local struct destructuring always names its type (`let P { x, y } = p;`). Bare `let { ... } =` is therefore always an import, and is allowed only at top level (`P0003`).
- `[SYN-8]` `+=` and other compound assignments do not exist. Assignment is a statement, not an expression.
- `[SYN-9]` Inside a type, top-level `|` is union. Bitwise OR inside a refinement predicate MUST be parenthesized.
- `[SYN-10]` A struct field shorthand `P { x }` means `P { x : x }`.

### 3.2 Expected Behaviors (Static and Dynamic Semantics)

#### 3.2.1 Bindings and scope

- `[BND-1]` `let x = e;` creates an immutable binding, and `let mut x = e;` a mutable one. Assignment to an immutable binding or through a shared borrow is `O0005`.
- `[BND-2]` Shadowing is allowed in any scope, including the same scope. A shadowed binding is still live and still subject to linearity: shadowing a live linear binding without consuming it is `O0002`.
- `[BND-3]` At top level, `fn`, `struct`, `type`, `trait`, and `satisfies` declarations are hoisted (usable anywhere in the module). Top-level `let` bindings and statements execute in source order. Reading a top-level `let` before its initializer has run is `N0009`.
- `[BND-4]` Two `fn`, `struct`, `type`, or `trait` declarations with the same name in one module are `N0002`.
- `[BND-5]` A `let` without an initializer is permitted only with `in`, or locally when every path assigns it before use (`N0009` otherwise).

#### 3.2.2 Evaluation order

- `[EVL-1]` Operands, call arguments, tuple and array elements, and struct-literal fields evaluate left to right in written order. A method receiver evaluates before its arguments.
- `[EVL-2]` `&&` and `||` short-circuit.
- `[EVL-3]` `if` evaluates its condition, then exactly one branch. `match` evaluates its scrutinee once, then tests arms top to bottom; the first arm whose pattern matches and whose guard is true is taken.
- `[EVL-4]` `while (c) body` repeats while `c` is true and has type Void. `loop { ... }` repeats until `break`. `break v` makes the loop's value `v`, and every `break` in one loop MUST have the same type (Void if no value). A `loop` with no reachable `break` has type `Never`. `break` with a value inside `while` is `T0001`.
- `[EVL-5]` `return e` exits the enclosing function (or lambda) with value `e`. `return`, `break`, `continue`, and calls to functions returning `Never` have type `Never`, which coerces to every type.

#### 3.2.3 Functions, methods, extensions

- `[FN-1]` `fn name[G](params) : R => body;` declares a function. The return type is mandatory. A parameter's type MAY mention any earlier parameter (dependent parameters).
- `[FN-2]` A function whose first parameter is named `this` is a **method** of the type of `this`. It may be declared in any module (an extension function). Method call `r.m(a)` resolves as follows:
  1. Collect the functions named `m` visible in the current scope (local and imported), trait methods available through bounds on `r`'s type, and trait-object methods.
  2. Try the receiver adjustments in order: by value, `&r`, `&mut r`, `*r` (repeated deref). The first adjustment level with at least one applicable candidate is used.
  3. More than one applicable candidate at that level is `N0003`. The caller can rename an import (`let { m as m2 } = lib;`) to disambiguate.
- `[FN-3]` `x.f` without a call is field access; `x.f(...)` is always a method call. Calling a field of function type requires `(x.f)(...)`.
- `[FN-4]` When a function's parameter type is `*mut T` and the argument is a `*mut T` binding, the argument is implicitly reborrowed, not moved.
- `[FN-5]` Generic type arguments are inferred from argument types and the expected result type, or supplied explicitly (`f[I32](x)`). An uninferable parameter is `T0004`.
- `[FN-6]` A generic value parameter (`[L : USize]`) MAY be inferred **from argument shape**. If a parameter's type is a singleton expression containing generic parameters (for example `bytes : SizeOf[T] * L`), the argument expression is unified syntactically, after normalizing compile-time-known subterms, with that expression, binding generic parameters to subexpressions. For example, `malloc(SizeOf[I32] * n)` binds `T = I32`, `L = n`, while `malloc(40)` fails with `T0004` unless explicit arguments are given.
- `[FN-7]` Only type-kind generic parameters (kind `Type`, or bounded by traits) are monomorphized. Value-kind generic parameters are passed as implicit runtime arguments if the body uses them as values, and are erased otherwise. An instantiation that would produce infinitely many monomorphic copies is `T0006`.
- `[FN-8]` A function declared `unsafe fn` may be called only inside `unsafe` (`U0001`).

#### 3.2.4 Lambdas and function values

- `[CLO-1]` `*(A, B) => R` is a **function pointer**: a code address with no captured environment. A named function, or a monomorphic instantiation `f[I32]`, is a value of function-pointer type. A function pointer to an uninstantiated generic function does not exist (`T0004`).
- `[CLO-2]` `(A, B) => R` is a **callable trait**. Every lambda expression `(x : A) => e` has its own unique, sized, anonymous type that satisfies the callable trait matching its signature. Function pointers also satisfy it. A callable trait may be used as a bound (`[F : (I32) => I32]`) or behind a borrow as a trait object (`*o ((I32) => I32)`).
- `[CLO-3]` Capture mode is inferred per captured binding: a Copy value is copied; a value the body moves is moved; a value the body mutates or mutably borrows is captured by `*mut`; anything else is captured by shared borrow. A closure's borrow captures give it origins, and it MUST NOT outlive them (`O0004`).
- `[CLO-4]` A closure that captures a linear value by move is linear. Calling it consumes it, so a second call is `O0001`.
- `[CLO-5]` Lambda parameter types MAY be omitted when the expected type determines them (`T0004` otherwise).

#### 3.2.5 Modules and program execution

- `[MOD-1]` Each file is a module. Module path `a::b` maps to file `a/b.tuff` relative to a source-set root (§3.3.14). A missing module is `N0004`.
- `[MOD-2]` `out` on a declaration exports it. `in` on a `let` without initializer (`in let x : T;`) declares a module input. `in` and `out` MAY be combined (`in out let x : T;` re-exports the input). Any type is allowed for an `in` binding, including `Type`, a trait type, or a borrow. Within the module, an `in` binding is an ordinary immutable binding whose value is supplied by the importer. It is **not** a compile-time constant (unless its kind is `Type`, see [MOD-6]).
- `[MOD-3]` `let { a, b as c } = path { x : e1, y : e2 };` imports exports `a` and `b` (renamed `c`) from an instance of module `path`. Every `in` of the module MUST be supplied exactly once (`N0007` missing, `N0008` unknown). Importing a non-exported name is `N0006`.
- `[MOD-4]` An import statement executes at its position in the importer's top-level sequence. In-arguments evaluate left to right. If the required instance does not exist yet, it is created and its top-level code runs to completion, recursively and depth-first for its own imports, before the importer continues. Each instance's top-level code runs at most once. Import cycles (in the static module graph) are `N0005`.
- `[MOD-5]` **Instance identity.** A module without `in` parameters has exactly one instance. A module with `in` parameters is instance-keyed:
  - If the type of every in-argument satisfies `Eq` (`Type` values count as `Eq`, compared by type equality), the import reuses an existing instance of that module whose arguments are all equal under `Eq`. Comparison happens at run time, in import execution order, against instances created earlier. If none matches, a new instance is created.
  - Otherwise, every import creates a new instance.
- `[MOD-6]` Types exported from an instance-keyed module are identified by (declaration, values of the module's `Type`-kind in-arguments). `Type`-kind in-arguments MUST be compile-time known (`T0001`). Value-kind in-arguments never affect type identity.
- `[MOD-7]` A borrow passed as an in-argument MUST have origin `global` (`O0007`).
- `[MOD-8]` **Program execution.** There is no `main`. Running a program executes the entry module's top-level statements in order. If the entry module ends with a tail expression (no `;`), its type MUST be `I32` or `Void` (`T0015`), and its value is the process exit code (`Void` means 0). How the exit code reaches the platform is platform-defined (ignored on bare metal). A tail expression in a non-entry module is `P0004`.

#### 3.2.6 Foreign functions

- `[EXT-1]` `extern let { malloc, free } = extern stdlib;` declares that the names `malloc` and `free` are symbols of the native library `stdlib`. Which native artifact `stdlib` denotes, and how it is linked, is implementation-defined.
- `[EXT-2]` `extern fn name[G](params) : R;` gives the Tuff signature of an extern symbol. Every `extern fn` MUST be named in an `extern let` in the same module (`N0010`). The signature is **trusted**: its refinements, origins, and linearity are assumed to be upheld by the native code.
- `[EXT-3]` Generic parameters of an `extern fn` are erased. They MUST appear only in types, never as runtime values (`T0001`).
- `[EXT-4]` Calling an `extern fn` is allowed in safe code. Extern functions are impure ([PUR-1]).
- `[EXT-5]` Parameters and results of `extern fn` use the target's C calling convention. Struct types crossing the boundary by value MUST be `extern struct` (`T0001`).

### 3.3 Business Rules (Type System)

#### 3.3.1 Primitive and core types

- `[TYP-1]` Primitive types and their layout:

  | Type | Size / representation |
  |---|---|
  | `I8 I16 I32 I64` | 1/2/4/8 bytes, two's complement |
  | `U8 U16 U32 U64` | 1/2/4/8 bytes |
  | `ISize USize` | pointer width of the target (4 or 8 bytes) |
  | `F32 F64` | IEEE 754 binary32 / binary64 |
  | `Bool` | 1 byte, `false` = 0, `true` = 1 |
  | `Char` | 4 bytes; a Unicode scalar value (U+0000–U+D7FF, U+E000–U+10FFFF) |
  | `Void` | 0 bytes; single value `()` |
  | `Never` | uninhabited; no values |
  | `Type` | compile time only; the type of types (`Type : Type`) |
  | `Origin` | compile time only; the kind of origin parameters |

- `[TYP-2]` An unsuffixed integer literal has type `I32`, and an unsuffixed float literal `F64`, unless the expected type is a numeric type (or a refinement or singleton of one), in which case the literal takes that type. Out-of-range literals for the inferred type are `R0001`. In all cases, binding `let x = 5;` adds the fact `x == 5`.
- `[TYP-3]` **Singleton types.** An expression in type position whose leftmost operand does not resolve to a type denotes a singleton type: the type whose only value is that expression's value. Its base type is the expression's type. Examples: `0`, `-1I8`, `SizeOf[T] * L`. A value has singleton type `e` if the solver proves it equals `e`.
- `[TYP-4]` **Compile-time known (CT-known) expressions:** literals; `SizeOf[T]` and `AlignOf[T]` for monomorphic `T`; immutable non-`in` `let` bindings with CT-known initializers; type-kind values; arithmetic over CT-known operands; and calls of pure, total functions with CT-known arguments.
- `[TYP-5]` `SizeOf[T]` and `AlignOf[T]` are built-in type-level functions yielding `USize`. They are CT-known after monomorphization.

#### 3.3.2 Compound types

- `[CMP-1]` **Structs.** `struct P { x : I32, y : I32 }`, constructed as `P { x : 1, y : 2 }`. Every field MUST be initialized exactly once (`T0016` missing, `T0014` unknown). Field order in memory is implementation-defined, except for `extern struct`, which uses the target's C layout (declared order, C alignment and padding). Struct fields have no visibility of their own: exporting a struct exports all of its fields.
- `[CMP-2]` **Arrays** `[T; n]`: `n` elements laid out contiguously with stride `SizeOf[T]` rounded up to `AlignOf[T]`. By-value arrays (locals, fields, parameters, returns) require `n` to be CT-known (`T0009`). Behind a pointer (`*o [T; n]`), `n` MAY be any `USize` expression, including runtime values. Array literals `[a, b, c]` have length 3, and `[v; n]` repeats a Copy value `v` `n` times.
- `[CMP-3]` **Slices** `[T]` are unsized and usable only behind a pointer (`T0009`). `*o [T]` is a fat pointer `(len : USize, ptr)`, length first. `*o [T; n]` coerces implicitly to `*o [T]`.
- `[CMP-4]` `.length` on an array, a slice pointer, or a `*Str` yields its `USize` length. It is pure and usable in refinements.
- `[CMP-5]` **Strings.** `Str` is unsized UTF-8 text. `*o Str` is a fat pointer `(len : USize, ptr)`, length first, where the length counts bytes. `CStr` is unsized, NUL-terminated bytes, and `*o CStr` is a single (thin) pointer.
- `[CMP-6]` **Tuples** `(A, B, ...)` with at least 2 elements; access is `.0`, `.1`. Tuple layout is implementation-defined.
- `[CMP-7]` **Trait objects.** `*o Tr` (a trait type behind a borrow) is a fat pointer `(data ptr, vtable ptr)`. The vtable holds function pointers in the trait's method declaration order. `*o P` coerces to `*o Tr` when `trait Tr satisfies P` exists. A trait whose method mentions `This` anywhere other than the receiver is not object-safe, and coercing to it is `T0018`.

#### 3.3.3 Unions

- `[UNI-1]` `A | B` is a union type. Unions are **normalized**: nested unions flatten; equal members dedupe; a member that is a subtype of another member is removed (subsumption, so `I32 | (I32 > 0)` is `I32`); member order is irrelevant. A union with exactly one member after normalization is that member.
- `[UNI-2]` A normalized union MUST have at most 256 members (`T0005`).
- `[UNI-3]` **Canonical member order.** Members are sorted by canonical name, using Unicode code-point order. The canonical name of a nominal type is its module path, `::`, and its name, followed by `[args]` of canonical names when generic. Primitives use their bare names. A singleton's canonical name is `Base=value` (for example `U8=0`), and a refinement's is the base's canonical name, a space, and the predicate's normalized source text.
- `[UNI-4]` **Layout.** Exactly one of the following applies, checked in order:
  1. *Pointer niche:* the members are exactly one pointer-like type (a borrow, a `then`-owning pointer, or a function pointer) and a singleton `0` of any integer type. The layout is that of the pointer, and the address 0 represents `0`.
  2. *Same-base:* every member is a singleton or refinement of one primitive base type. The layout is the base type's, with no tag.
  3. *Tagged:* a `U8` tag at offset 0 holding the member's index in canonical order, followed by the payload at the smallest offset aligned to the largest member alignment. The union's size is rounded up to its alignment, and its alignment is the maximum of 1 and every member's alignment.
- `[UNI-5]` Constructing: a value of member type `A` is implicitly a value of `A | B` (union upcast). Accessing a member's fields or methods requires narrowing first (`T0014`).
- `[UNI-6]` Unions satisfy `Eq` (or `Copy`) when every member does. `==` is true when both tags are equal and the payloads are `Eq`-equal.
- `[UNI-7]` Algebraic data types are expressed as unions of structs, for example `struct Some[T] { value : T } struct None {} type Option[T] = Some[T] | None;`.

#### 3.3.4 Type aliases and nominal `then` types

- `[ALI-1]` `type N[G] = T;` (without `then`) is a transparent alias: `N[X]` is interchangeable with `T[X/G]`.
- `[ALI-2]` `type N[G] = T then f;` declares a new **nominal, linear** type whose representation is `T`. It is not interchangeable with `T`, except that the declaring module may convert between them implicitly. `struct S {...} then f;` declares a linear struct.
- `[ALI-3]` The `then` function `f` MUST take exactly one parameter, whose type is the declared type, by value (`T0001`).

#### 3.3.5 Refinement types

- `[REF-1]` A refinement type is written `Base <operator-continuation>`. The base type is the leftmost operand of a Boolean expression and stands for the value being refined. Examples: `I32 > 0`, `I32 % 2 == 0`, `USize < this.size()`. The predicate MAY be any pure Boolean expression ([PUR-1]); an impure call is `T0007`. Only the leftmost occurrence denotes the value.
- `[REF-2]` **Sugar:** a relational operator immediately after `&&` or `||` implicitly takes the refined value as its left operand. `I32 > 0 && < 10` means `v > 0 && v < 10`.
- `[REF-3]` Parameter refinements MAY mention earlier parameters and `this`: `fn index[T](this : *ArrayList[T], index : USize < this.size()) : T`.
- `[REF-4]` **Subtyping.** `A pred1` is a subtype of `A pred2` when the solver proves `pred1 ⇒ pred2` under the current facts. Any refinement of `A` is a subtype of `A`. Subtype coercion is implicit wherever a value of a supertype is expected. When the implication is unproven, the result is `R0001`.
- `[REF-5]` **Obligation discharge at call sites.** A refinement on a parameter is an obligation for the **caller**: the argument's predicate MUST be provable from the facts at the call site. The function body never checks the predicate at run time, and inside the body the predicate is a fact. Callers usually establish such facts with guards (narrowing), for example `if (i < list.size()) list.index(i) else ...`.
- `[REF-6]` A refinement on a return type is an obligation at every `return` and at the tail expression.
- `[REF-7]` `x as (T pred)` is an explicit refinement cast. It carries the same obligation as the implicit coercion, and provides no unchecked escape.
- `[REF-8]` Floats MAY be refined. Facts from float comparisons and arithmetic are reasoned about under exact IEEE 754 semantics, so for example a NaN fails every ordered comparison, and `x > 0.0` excludes NaN.

#### 3.3.6 Flow facts and the solver

- `[SOL-1]` **Logic.** The solver decides quantifier-free formulas in the combination of:
  - linear integer arithmetic over mathematical (unbounded) integers, including multiplication, division, and modulo by CT-known constants;
  - uninterpreted functions with congruence: a pure call `f(a1..an)` is a term, and equal arguments give equal results. Non-linear products of two non-constant terms, and division or modulo by a non-constant, are uninterpreted function terms;
  - IEEE 754 binary32/binary64 floating-point arithmetic and comparison (exact);
  - Booleans and singleton/union tag atoms (`x is T`).

  Fields of immutable places, `.length`, and dereferences `*p` of shared borrows are terms.
- `[SOL-2]` Every integer-typed term carries its type's range as a fact (for example, `0 ≤ u ≤ 255` for `U8`).
- `[SOL-3]` **Fact sources:**
  1. In the then-branch of `if (c)`, `c` holds; in the else-branch, `!c` holds.
  2. In a `while (c)` body, `c` holds. After the loop, `!c` holds if the loop contains no `break`.
  3. **Early exit:** after `if (c) e1` (or `if (c) e1 else e2`) where `e1` has type `Never`, `!c` holds for the rest of the block (symmetrically for `e2`).
  4. In a `match` arm, the arm's pattern test and guard hold. In later arms, the negations of earlier unguarded patterns hold.
  5. `let y = e;` and `y = e;` add `y == e` when `e` is expressible in the logic.
  6. A binding or parameter of refined type `T p` contributes `p` about it.
  7. `x is T` and `x == s` / `x != s` against a singleton union member narrow `x` and contribute tag facts.
- `[SOL-4]` **Decay.** Assigning a binding, taking `&mut` of it (or of any place within it), or passing it as a `*mut` receiver removes every fact mentioning it or a term built from it (such as `x.size()`, `x.f`, `*x`). A call to a non-pure function removes every fact mentioning a mutable global the callee may access ([BOR-6]). An `unsafe` block removes every fact mentioning a place the block may write.
- `[SOL-5]` **Loops.** At a loop head, facts mentioning any binding assigned or mutably borrowed anywhere in the loop body are removed. Only that binding's **declared type** (including its refinement) survives, so a refined `let mut` acts as the loop invariant. Every assignment MUST satisfy the binding's declared type (`R0001`). Example: `let mut i : USize <= n = 0; while (i < n) { ...; i = i + 1; }` checks.
- `[SOL-6]` **Narrowing targets.** Narrowing applies to bindings and to field paths of bindings (`a.b.c`). It holds until a decay event affects the binding.
- `[SOL-7]` Facts are sound: a fact present at a program point MUST be true at run time whenever execution reaches that point in a program free of undefined behavior.

#### 3.3.7 Proof obligations

Each of the following generates an obligation that MUST be proven from the facts at that point, outside `unsafe`:

| Rule | Operation | Obligation | Error |
|---|---|---|---|
| `[OBL-1]` | Integer `+ - *`, unary `-`, `<<` | The mathematically exact result is within the result type's range | `R0002` |
| `[OBL-2]` | `a / b`, `a % b` (integer) | `b != 0` | `R0004` |
| `[OBL-3]` | Signed `a / b`, `a % b` | `!(a == MIN && b == -1)` | `R0005` |
| `[OBL-4]` | `x << n`, `x >> n` | `0 ≤ n < bit width of x` | `R0006` |
| `[OBL-5]` | `p + i` (pointer arithmetic) | `0 ≤ i < length` of the array or slice `p` points to | `R0003` |
| `[OBL-6]` | Narrowing / sign-changing int cast, float→int cast, Char→narrower-int cast | Value representable in the target type (float: not NaN and truncated value in range) | `R0007` |
| `[OBL-7]` | Coercion to a refinement or singleton type; parameter and return refinements | Predicate holds | `R0001` |

- `[OBL-8]` Integer division truncates toward zero, and `%` has the sign of the dividend. `>>` is arithmetic on signed and logical on unsigned types. `&`, `|`, `^`, and `!` on integers act on the two's-complement bit pattern and carry no obligation.
- `[OBL-9]` Float arithmetic follows IEEE 754 round-to-nearest-even, and carries no obligation (infinities and NaN are valid values).
- `[OBL-10]` **Pointer arithmetic.** `p + i` where `p : *o [T; n]`, `*o [T]` (or the `mut` forms) and `i` is an integer yields `*o T` (or `*o mut T`) pointing at element `i`. `*(&a + i)` reads element `i`. Pointer arithmetic on an element pointer `*o T`, and pointer subtraction, are permitted only in `unsafe`.

#### 3.3.8 Dependent types

- `[DEP-1]` Types are values of type `Type`. Functions MAY take and return `Type`, for example `fn Matrix(r : USize, c : USize) : Type => [[F64; c]; r];`, and such calls MAY appear in type position (`let m : Matrix(2, 3) = ...;`).
- `[DEP-2]` A type MAY mention any binding in scope, mutable or immutable. Mentions of a mutable binding are subject to decay ([SOL-4]): after the binding is assigned, any binding whose type mentioned it is retyped by the checker to the type's base with the stale predicate removed, and uses that need the old type fail with `R0001`.
- `[DEP-3]` **Type equality.** Two types are equal when, after normalizing (evaluating every CT-known subexpression and every type-level call with CT-known arguments), they are structurally identical. Failing that, they are equal when their remaining value subexpressions pair up position by position and the solver proves each pair equal. So `[I32; 2 + 2]` equals `[I32; 4]`, and `*o [I32; n + 1]` equals `*o [I32; 1 + n]`.
- `[DEP-4]` Generic parameters may have value kinds (`[L : USize]`), type kinds (`[T]`, `[T : Type]`, `[T : Show & Eq]`), or the origin kind (`[src : Origin]`). If what follows `:` is a type, the parameter is a value of that type; if it is a `&`-joined list of traits, it is a type with those bounds.

#### 3.3.9 Purity, totality, and compile-time evaluation

- `[PUR-1]` A function is **pure** if it (transitively) performs none of the following: assigning through a `*mut` parameter or any non-local place; creating `&mut` to a non-local place; reading or writing a mutable global; calling an extern, `unsafe fn`, closure, trait-object method, or impure function; or containing an `unsafe` block. Mutating its own locals is allowed. Purity is inferred, never declared. Mutually recursive functions are assumed pure until shown otherwise (greatest fixed point).
- `[PUR-2]` Every function called inside a type-position expression (including refinement predicates) MUST be pure (`T0007`) **and** total (`T0008`).
- `[TOT-1]` A function is **total** if every loop and every recursive call in it terminates by a decreasing measure:
  - *Self-recursion:* there exists one parameter position `k` such that, at every recursive call, either the solver proves `0 ≤ arg_k < param_k` (integer parameters), or `arg_k` is a field projection of `param_k` reached through ownership (structural).
  - *Loops:* for a `while (c)` loop, the candidate measures are, for every atom of `c` of the form `v < e`, `v <= e`, `v > e`, or `v >= e` with `v` a mutated integer binding, the expression `e - v` (for `<`/`<=`) or `v - e` (for `>`/`>=`). The loop is terminating if, for some candidate `m`, the solver proves `c ⇒ m ≥ 0` at the loop head and `m` strictly smaller at the end of every iteration path. `loop { }` in a function that must be total requires every iteration path to `break` or to satisfy the same measure condition on a `break`-guarding `if`.
  - Calls to total functions only. Mutual recursion among functions that must be total is rejected (`T0008`).
- `[TOT-2]` Functions not required to be total MAY run forever (for example a bare-metal event loop).
- `[TOT-3]` **Fuel.** Each compile-time evaluation has a budget of evaluation steps, and each obligation has a budget of solver steps. The defaults are 1,000,000 evaluation steps and 100,000 solver steps. Implementations MUST allow users to raise both. Exhausting a budget is `R0008`. What counts as a step is implementation-defined.

#### 3.3.10 Ownership, moves, and Copy

- `[OWN-1]` Every value has exactly one owner. A by-value use (passing, returning, assigning, initializing, or capturing by move) of a non-Copy binding **moves** it, and later use is `O0001`. A binding moved on any path into a join point is moved after the join.
- `[OWN-2]` Reassigning a moved `let mut` binding makes it live again.
- `[OWN-3]` Moving out of a borrow (`*p` of non-Copy type by value) is `O0006`.
- `[OWN-4]` **Copy.** Types satisfying `Copy` are copied, not moved. Primitives, `Void`, shared borrows `*o T`, and function pointers are Copy. Arrays, tuples, and unions are Copy when all their element or member types are. `*o mut T` is not Copy. A user struct is Copy through `trait Copy satisfies P;`, which requires all fields to be Copy and the type not to be linear (`T0003`).
- `[OWN-5]` There are no implicit destructors. Values that are not linear are discarded silently when they go out of scope.

#### 3.3.11 Linear types (`then`)

- `[LIN-1]` A value of a type declared with `then f` is **linear**. On every path that leaves its scope normally (block end, `return`, `break`, `continue`), a linear binding MUST have been moved (consumed) exactly once (`O0002`). Moving it to another binding, field, or call transfers the obligation. Paths that diverge (`Never` via an infinite loop) carry no obligation.
- `[LIN-2]` Linearity propagates: a struct with a linear field, a union with a linear member, a tuple or array with linear elements, and a closure capturing a linear value by move are all linear. A linear type never satisfies `Copy`.
- `[LIN-3]` A struct declared with its own `then f` MUST NOT be destructured, nor have fields moved out of it, except inside `f` or inside `unsafe` (`O0006`). A struct that is linear only through its fields MAY be destructured.
- `[LIN-4]` Discarding a linear value as an expression statement (`make();`) is `O0002`.
- `[LIN-5]` **Owning pointers.** A pointer type declared with `then` (for example `type Alloc[T] = *mut T then free;`) is an **owning pointer**. It has no written origin and is not tied to any binding. Dereferencing it (`*p`, `p.field`) is allowed while it is live. A borrow taken through it (`&*p`, `&mut *p`) has the owning binding as its origin.

Reference library pattern (illustrative; the standard library is not part of this specification):

```tuff
extern let { malloc, free } = extern stdlib;
type Alloc[T] = *mut T then free;
extern fn malloc[T, L : USize](bytes : SizeOf[T] * L) : Alloc[[T; L]] | 0;
extern fn free[T](this : Alloc[T]) : Void;
```

#### 3.3.12 Borrows and origins

- `[BOR-1]` `&x` creates `*o T`, and `&mut x` creates `*o mut T`, where `o` is the origin. `*p` dereferences. `p.field` and method receivers auto-deref, and receivers auto-borrow ([FN-2]).
- `[BOR-2]` **Aliasing:** at any point, a place has either any number of live shared borrows or exactly one live mutable borrow. While a mutable borrow is live, the place MUST NOT be read, written, or borrowed except through that borrow. While a shared borrow is live, the place MUST NOT be written or mutably borrowed. Violations are `O0003`.
- `[BOR-3]` **Non-lexical lifetimes:** a borrow is live from its creation to its last use on any path.
- `[BOR-4]` **Origins.** An origin is written between `*` and the optional `mut`: `*list I32`, `*list mut I32`. It names one of the following:
  - a binding in scope, meaning the borrow points into that binding (for a borrow-typed parameter, into what that parameter borrows);
  - an `Origin` generic parameter, as in `struct View[src : Origin] { data : *src [U8] }`, used as `View[buf]`;
  - the reserved origin `global`, meaning the borrow points into top-level data or a string literal.
- `[BOR-5]` Origins are required in function return types and struct field types (`O0008`). They are inferred, and MAY be omitted, for parameter types (each parameter's origin is supplied by the caller) and for local `let` annotations. Disambiguation of `*name T`: if `name` resolves to a binding, an `Origin` parameter, or `global`, it is an origin; if it resolves to a type, it is the pointee type. A borrow MUST NOT be used after its origin is moved, mutated in conflict with [BOR-2], or out of scope (`O0004`). Returning a borrow whose origin is a local or a by-value parameter is `O0004`.
- `[BOR-6]` **Mutable globals.** Top-level `let mut` bindings are borrow-checked like locals. Each function is (transitively, by inference) classified per mutable global `G` as reading `G`, writing `G`, or neither. Calling a function that writes `G` while any borrow of `G` is live, or that reads `G` while a mutable borrow of `G` is live, is `O0003`. Borrows of top-level bindings have origin `global`.

#### 3.3.13 Traits

- `[TRT-1]` `trait Tr[G] { fn m(this : *This, ...) : R; ... }` declares a trait. `This` is the satisfying type. Methods have no default bodies in 0.1.0 (`P0003`).
- `[TRT-2]` `trait Tr[A] satisfies P;` declares that `P` satisfies `Tr[A]` with an **assumed vtable**: for each trait method `m`, a function named `m` visible at the declaration, whose signature equals the trait's with `This := P`, is used. A missing or mismatched function is `T0011`.
- `[TRT-3]` `trait Tr satisfies P as { m : f, ... };` gives an **explicit vtable**. Every trait method MUST be mapped exactly once to a function of the matching signature (`T0011`).
- `[TRT-4]` At most one satisfaction may exist per (trait instantiation, type) in a program (`T0010`).
- `[TRT-5]` Traits are used as generic bounds (`[T : Show & Eq]`, statically dispatched and monomorphized) and as trait objects (`*o Show`, dynamically dispatched through the vtable). A call needing an unsatisfied bound is `T0003`.
- `[TRT-6]` Traits MAY be generic (`trait Into[T] { fn into(this : This) : T; }`). Associated types, default methods, and supertraits do not exist in 0.1.0.
- `[TRT-7]` **Language traits** (known to the compiler, declared in the core):

  | Trait | Method | Operator |
  |---|---|---|
  | `Copy` | (none) | copy instead of move |
  | `Eq` | `fn eq(this : *This, other : *This) : Bool` | `==`, `!=` (`!=` is `!eq`) |
  | `Ord` | `fn cmp(this : *This, other : *This) : -1I8 \| 0I8 \| 1I8` | `<` `<=` `>` `>=` |
  | `Add[R, O]` `Sub[R, O]` `Mul[R, O]` `Div[R, O]` `Rem[R, O]` | `fn op(this : This, other : R) : O` (`add`, `sub`, `mul`, `div`, `rem`) | `+ - * / %` |
  | `BitAnd[R, O]` `BitOr[R, O]` `BitXor[R, O]` `Shl[R, O]` `Shr[R, O]` | `bitand`, `bitor`, `bitxor`, `shl`, `shr` | `& \| ^ << >>` |
  | `Neg[O]` `Not[O]` | `fn neg(this : This) : O`, `fn not(this : This) : O` | unary `-`, `!` |

  `&&` and `||` are not overloadable. On primitive operands, operators are built in, and the obligations of §3.3.7 apply. Built-in satisfactions: integer types satisfy `Copy`, `Eq`, `Ord`, `BitAnd`, `BitOr`, `BitXor`, and `Not` (with themselves), but **not** the arithmetic or shift traits, because those carry obligations a generic caller cannot see. Float types satisfy `Copy`, `Eq`, `Add`, `Sub`, `Mul`, `Div`, `Rem`, and `Neg` (not `Ord`, because of NaN). `Bool` satisfies `Copy`, `Eq`, `Ord`, and `Not`. `Char` satisfies `Copy`, `Eq`, and `Ord`. `Void` satisfies `Copy` and `Eq`.

#### 3.3.14 Platforms: `expect` / `actual`

- `[PLT-1]` The source root contains a `common/` source set and one directory per platform (for example `windows/`, `linux/`, `baremetal-arm/`). A build selects exactly one platform. Module paths resolve in the selected platform set first, then in `common/`. A module path present in both is `N0002`.
- `[PLT-2]` `expect` declarations (`fn`, `let`, `struct`, `type`) MUST appear only in `common/` (`X0005`). Each `expect` MUST have exactly one `actual` with the same module path, name, and an identical signature in the selected platform set (`X0001` missing, `X0002` duplicate, `X0003` mismatched). An `actual` without an `expect` is `X0004`.

#### 3.3.15 Pattern matching and narrowing

- `[PAT-1]` Patterns: literal (`0`, `true`, `"a"`); wildcard `_`; binding `n`; type with optional destructuring (`Some[I32] { value }`, `None`); tuple `(a, b)`; parenthesized type `(I32 > 0)`. A guard `case p if (cond) =>` adds a condition. An identifier pattern that resolves to a type is a type pattern, and otherwise it is a binding.
- `[PAT-2]` A type pattern `T` matches when `scrutinee is T`. A literal pattern matches when `scrutinee == literal`.
- `[PAT-3]` **Exhaustiveness.** The union of unguarded arm patterns MUST be proven to cover the scrutinee type, using union members, Bool values, and the solver for integer, float, and refinement coverage (`T0002`). For example, matching on `I32 >= 0` with arms `case 0` and `case n if (n > 0)` is not exhaustive (the guarded arm does not count), while `case 0` plus `case (I32 > 0)` is.
- `[PAT-4]` **`is`.** `x is T` evaluates at run time. For union members it tests the tag (or null for a pointer niche); for refinements it evaluates the (pure) predicate. The result narrows `x` to `T` in the true branch, and to the remaining members (or the negated predicate) in the false branch.

#### 3.3.16 Casts

- `[CST-1]` `x as T` in safe code is allowed only for:
  - integer ↔ integer (widening is free; narrowing or sign change carries `[OBL-6]`);
  - integer → float (round to nearest even);
  - float → float (round to nearest even);
  - float → integer (carries `[OBL-6]`; truncates toward zero);
  - `Bool` → integer (0/1);
  - `Char` → integer (scalar value; narrower than `U32` carries `[OBL-6]`);
  - refinement or singleton casts (`[REF-7]`);
  - union upcasts.

  Any other cast is `T0012`.
- `[CST-2]` Inside `unsafe`, `x as T` where no safe cast applies and `SizeOf` of both types are equal reinterprets the bits. Byte order is the target's.

#### 3.3.17 `unsafe`

- `[UNS-1]` `unsafe { ... }` is a block expression. `unsafe fn` bodies are implicitly unsafe. Inside them:
  1. borrow checking (`O0003`, `O0004`, `O0006`) is not enforced;
  2. proof obligations (§3.3.7, refinement coercions) are assumed true;
  3. reinterpret casts ([CST-2]) and element-pointer arithmetic ([OBL-10]) are allowed;
  4. `unsafe fn` may be called.

  Type checking, linearity (`O0002`), and move checking (`O0001`) remain enforced. Using any of items 1–4 outside `unsafe` is `U0001`.
- `[UNS-2]` Violating an assumption inside `unsafe` (for example dereferencing a dangling pointer, or a false refinement) is **undefined behavior**.

### 3.4 Workflows

#### 3.4.1 Checking pipeline

A conforming checker processes a program in these phases. It MUST report all diagnostics it finds, continuing after errors where recovery is possible, in the order of §4.1.

1. **Load:** resolve the entry module and, transitively, all imported modules in the selected platform and `common` sets (`N0004`, `N0005`, `PLT` rules).
2. **Lex and parse** each file (`L`, `P` codes).
3. **Resolve names**, hoisting module-level declarations (`N` codes, `X` codes).
4. **Type check:** inference, monomorphization, normalization, satisfaction checks, exhaustiveness, purity and totality (`T` codes).
5. **Prove:** collect facts and discharge obligations (`R` codes).
6. **Ownership:** moves, linearity, borrows, origins (`O` codes); unsafe usage (`U` codes).
7. **Lint:** warnings (`W` codes).

A program is **accepted** if and only if no error-severity diagnostic is produced. Warnings do not affect acceptance unless promoted with `deny` (§4.3).

#### 3.4.2 Execution

1. Execute the entry module's top-level statements in order, performing imports at their positions ([MOD-4]).
2. If the entry module has a tail expression, its value is the exit code ([MOD-8]).
3. A program that runs off the end without a tail expression exits with code 0.

---

## 4. Edge Cases and Error Handling

### 4.1 Diagnostic format

- `[DGN-1]` Every diagnostic has these fields: `code`; `severity` (`error` or `warning`); **what** (`message`); **where** (`file`, `line`, `column`, `endLine`, `endColumn`); **why** (`reason`); **how to fix** (`fix`); and zero or more `notes`, each with a message and its own location.
- `[DGN-2]` Lines and columns are 1-based. Columns count Unicode scalar values (code points) within the line, and a tab counts as 1. `endLine`/`endColumn` point one past the last character of the span.
- `[DGN-3]` **Text format** (default):

  ```
  {file}:{line}:{column}: {severity}[{code}]: {message}
    why: {reason}
    fix: {fix}
    note: {noteFile}:{noteLine}:{noteColumn}: {noteMessage}
  ```

  There is one `note:` line per note, and `file` is the path relative to the source root, using `/` separators.
- `[DGN-4]` **JSON format** (on request): JSON Lines, one object per diagnostic:

  ```json
  {"code":"R0001","severity":"error","message":"...","file":"common/main.tuff","line":12,"column":9,"endLine":12,"endColumn":10,"reason":"...","fix":"...","notes":[{"message":"...","file":"...","line":4,"column":30}]}
  ```

  All keys are always present (`notes` may be `[]`).
- `[DGN-5]` Diagnostics are sorted by `file` (code-point order), then `line`, `column`, and `code`. Identical input and fuel configuration MUST produce byte-identical output.
- `[DGN-6]` The `message`, `reason`, and `fix` text MUST be the templates in §4.2 with `{placeholders}` substituted. Placeholders render source fragments verbatim, wrapped in backticks.

### 4.2 Diagnostic catalog

**Lexical (L)**

| Code | Message (what) | Reason (why) | Fix (how) |
|---|---|---|---|
| L0001 | invalid UTF-8 in source file | Tuff source files must be valid UTF-8 | re-encode the file as UTF-8 |
| L0002 | unterminated block comment | a `/*` was opened but its matching `*/` was never found (block comments nest) | add the missing `*/` |
| L0003 | unterminated {kind} literal | the literal reaches the end of the line or file without its closing quote | add the closing quote |
| L0004 | invalid escape `{escape}` | only `\n \t \r \0 \\ \" \' \xHH \u{...}` are valid, and `\0` is not allowed in `c"..."` | use a valid escape or remove it |
| L0005 | invalid numeric literal `{text}` | the literal contains a digit invalid for its base or an unknown suffix | correct the digits or use a valid suffix |
| L0006 | literal `{text}` out of range for `{type}` | the value cannot be represented in the suffix type | use a wider type suffix or a smaller value |
| L0007 | unexpected character `{char}` | this character cannot begin any Tuff token | remove the character |

**Parse (P)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| P0001 | expected {expected}, found `{found}` | the grammar does not allow `{found}` here | insert {expected} or remove `{found}` |
| P0002 | missing parentheses around {construct} condition | `if`, `while`, and `match` require a parenthesized condition | write `{construct} ({cond})` |
| P0003 | `{form}` is not allowed here | {context} does not permit `{form}` | remove `{form}` or move it to a permitted position |
| P0004 | tail expression in non-entry module `{module}` | only the entry module's final expression is used as the exit code | add `;` after the expression |

**Names and modules (N)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| N0001 | undefined name `{name}` | no declaration, binding, or import named `{name}` is in scope | declare or import `{name}`, or fix the spelling |
| N0002 | duplicate definition of `{name}` | `{name}` is already defined in this module (or in both source sets) | rename or remove one definition |
| N0003 | ambiguous method `{name}` for receiver type `{type}` | {count} functions named `{name}` apply to this receiver | rename one import with `as` and call that name |
| N0004 | module `{path}` not found | no file `{file}` exists in the platform or common source set | create the module or fix the path |
| N0005 | import cycle: {cycle} | modules execute their imports first, so a cycle has no valid execution order | break the cycle by moving shared declarations to another module |
| N0006 | `{name}` is not exported by `{module}` | only `out` declarations can be imported | mark the declaration `out` or import another name |
| N0007 | missing module input `{name}` for `{module}` | every `in let` of an imported module must be supplied | add `{name} : value` to the import arguments |
| N0008 | unknown module input `{name}` for `{module}` | `{module}` declares no `in let {name}` | remove the argument or fix its name |
| N0009 | `{name}` used before initialization | `{name}` has not been assigned on every path reaching this use | initialize `{name}` before this use |
| N0010 | extern function `{name}` has no extern binding | every `extern fn` must be named in an `extern let { ... } = extern lib;` | add `{name}` to an `extern let` |

**Types (T)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| T0001 | expected type `{expected}`, found `{found}` | {detail} | change the expression or the annotation so the types agree |
| T0002 | non-exhaustive match: {missing} not covered | every value of `{type}` must match an unguarded arm | add an arm for {missing} or a `case _` |
| T0003 | `{type}` does not satisfy `{trait}` | {context} requires `{trait}` | add `trait {trait} satisfies {type};` or use another type |
| T0004 | cannot infer `{param}` | neither the arguments, their shape, nor the expected type determine `{param}` | supply it explicitly, as in `{fn}[...]` |
| T0005 | union has {count} members; the maximum is 256 | the union tag is a single `U8` | split the union into nested types |
| T0006 | infinite instantiation of `{fn}` | monomorphizing `{fn}` requires instantiating it with ever-larger types | make the recursion use a fixed type argument |
| T0007 | impure call `{call}` in a type | types may only contain pure functions; `{callee}` {impurity} | remove the impure operation from `{callee}` or the call from the type |
| T0008 | `{fn}` is not provably total | `{fn}` is evaluated at compile time and {why} | add a decreasing measure (a parameter or loop bound that strictly decreases) |
| T0009 | unsized type `{type}` used by value | `{type}` has no compile-time size | place it behind a pointer, for example `*{type}` |
| T0010 | duplicate satisfaction of `{trait}` for `{type}` | a type may satisfy a trait instantiation only once | remove one `satisfies` declaration |
| T0011 | `{type}` cannot satisfy `{trait}`: method `{method}` {problem} | each trait method needs exactly one function with the signature `{signature}` | define the function or map it with `as { {method} : f }` |
| T0012 | invalid cast from `{from}` to `{to}` | this conversion is not a permitted safe cast | use a permitted cast, or `unsafe` for a same-size reinterpretation |
| T0013 | `{fn}` takes {expected} arguments but {found} were given | argument count must match the parameter count | pass exactly {expected} arguments |
| T0014 | no field or member `{name}` on `{type}` | {detail} | use an existing field, or narrow the union with `is` first |
| T0015 | exit expression has type `{type}` | the entry module's tail expression must be `I32` or `Void` | convert it to `I32` or end it with `;` |
| T0016 | missing field `{name}` in `{type}` literal | every field must be initialized | add `{name} : value` |
| T0017 | expected a type, found value `{expr}` (or the reverse) | {detail} | use a type here, or a value |
| T0018 | trait `{trait}` is not object-safe | method `{method}` uses `This` outside the receiver | use a generic bound instead of a trait object |

**Proofs (R)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| R0001 | cannot prove `{predicate}` | `{target}` requires `{predicate}`, but the known facts {facts} do not imply it | guard the use with `if ({predicate})` or refine the source's type |
| R0002 | `{expr}` may overflow `{type}` | the exact result may lie outside {range} | guard the operands' ranges or use a wider type |
| R0003 | index `{index}` may be out of bounds | element access requires `0 <= {index} < {length}` | guard with `if ({index} < {length})` |
| R0004 | divisor `{divisor}` may be zero | division and remainder require a non-zero divisor | guard with `if ({divisor} != 0)` |
| R0005 | `{expr}` may overflow (MIN / -1) | signed division of the minimum value by -1 is not representable | guard against `{lhs} == MIN && {rhs} == -1` |
| R0006 | shift amount `{amount}` may be out of range | the shift amount must satisfy `0 <= {amount} < {bits}` | guard the shift amount |
| R0007 | `{expr}` may not fit in `{type}` | the cast requires the value to be representable in `{type}` | guard the value's range before casting |
| R0008 | {budget} budget exhausted | proving or evaluating `{subject}` exceeded {limit} steps | simplify the expression or raise the {budget} budget |

**Ownership (O)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| O0001 | use of moved value `{name}` | `{name}` was moved at {moveSite} | use it before the move, borrow instead of moving, or make the type `Copy` |
| O0002 | linear value `{name}` not consumed | `{type}` is declared with `then {consumer}`; it must be consumed on every path | call `{consumer}({name})` or move it before this point |
| O0003 | cannot {access} `{place}` while it is borrowed | a {kind} borrow created at {borrowSite} is still in use at {useSite} | end the borrow before this access, or restructure the code |
| O0004 | borrow may outlive its origin `{origin}` | `{origin}` {event} while the borrow is still live | keep `{origin}` alive and unchanged while the borrow is used |
| O0005 | cannot assign to `{place}` | `{place}` is {why} | declare it `let mut` or assign through a `*mut` borrow |
| O0006 | cannot move out of `{place}` | {why} | copy, clone, or borrow the value instead |
| O0007 | module input `{name}` must be a global borrow | borrows passed as module inputs must have origin `global` | pass a borrow of top-level data |
| O0008 | missing origin in `{type}` | borrows in return types and struct fields must name their origin | write `*origin {pointee}` |

**Unsafe (U)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| U0001 | {operation} requires `unsafe` | {operation} can violate memory safety | wrap it in `unsafe { ... }` |

**Platforms (X)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| X0001 | missing `actual` for `{name}` on platform `{platform}` | every `expect` needs exactly one `actual` per platform | add `actual {decl}` in `{platform}/{file}` |
| X0002 | duplicate `actual` for `{name}` | only one `actual` per `expect` is allowed | remove the extra `actual` |
| X0003 | `actual {name}` does not match its `expect` | expected `{expected}`, found `{found}` | make the signatures identical |
| X0004 | `actual {name}` has no `expect` | an `actual` implements an `expect` declared in `common/` | add `expect {decl}` in common or remove `actual` |
| X0005 | `expect` outside `common/` | expectations are declared in common code | move the declaration to `common/` |

**Warnings (W)**

| Code | Message | Reason | Fix |
|---|---|---|---|
| W0001 | unused binding `{name}` | `{name}` is never read | remove it or rename it to `_{name}` |
| W0002 | unused import `{name}` | `{name}` is imported but never used | remove it from the import list |
| W0003 | unreachable code | the preceding expression has type `Never` | remove the unreachable code |
| W0004 | condition `{cond}` is always {value} | the known facts prove the condition {value} | remove the redundant check |
| W0005 | unnecessary `unsafe` block | the block contains no operation that requires `unsafe` | remove `unsafe` |

Bindings and imports whose names begin with `_` are exempt from W0001 and W0002.

### 4.3 Warning control

- `[WRN-1]` Implementations MUST allow setting each warning code to `allow` (not reported), `warn` (default; reported, non-fatal), or `deny` (reported with severity `error`, and the program is rejected).

### 4.4 Specific edge cases

| Situation | Behavior |
|---|---|
| Empty source file | Valid module with no declarations; as the entry, it exits with code 0. |
| `fn add(a : I32, b : I32) : I32 => a + b;` | Rejected with `R0002`. Overflow proof is strict, with no runtime fallback. |
| Guard, then mutation, then call: `if (i < l.size()) { l.push(x); l.index(i) }` | Rejected with `R0001`. The `&mut l` from `push` decays `i < l.size()`. |
| Union with 257 members | `T0005`. |
| `match` on `Bool` with only `case true` | `T0002`. |
| Linear value on a path ending in `return` without being consumed | `O0002`. |
| Linear value on a path ending in an infinite `loop` | No error ([LIN-1]). |
| `malloc(40)` with an `[FN-6]` singleton parameter | `T0004`; write `malloc[I32, 10](SizeOf[I32] * 10)` or pass a matching shape. |
| Compile-time evaluation that does not terminate | Prevented by `[TOT-1]` (`T0008`). If evaluation is merely long, `R0008`. |
| Deep recursion overflowing the stack at run time | **Undefined behavior.** Outside the safety guarantee. |
| Integer `x as U8` where `x : I32` with no facts | `R0007`. |
| `0.0 / 0.0` | NaN, with no error (IEEE). |
| `F64` NaN cast to `I32` | `R0007` unless the solver proves non-NaN. |
| Two imports of a module with `Eq` in-args, equal values | One shared instance; top-level code runs once. |
| Two imports with a non-`Eq` in-arg | Two instances; top-level code runs twice. |
| Shadowing a live linear binding | `O0002` at the shadowing point. |
| Dangling-else `if (a) if (b) x else y` | `else` belongs to `if (b)`. |
| `a < b < c` | `P0001`. |

---

## 5. Non-Functional Requirements

- **Performance:** Compile-time evaluation MUST stop after the evaluation budget (default 1,000,000 steps per evaluation) and each obligation after the solver budget (default 100,000 steps), both user-raisable ([TOT-3]). No runtime performance targets are specified, but the language mandates no runtime checks for proven obligations, and none exist for them.
- **Scalability:** Unions are limited to 256 members. Program, module, and function sizes are not limited by this specification.
- **Security (soundness):** The core guarantee is that for an accepted program, execution of code outside `unsafe` blocks, `unsafe fn` bodies, and extern functions never performs an out-of-bounds access, use-after-free, double free, read of a moved or uninitialized value, null dereference of a non-nullable type, access to the wrong union member, integer overflow, integer division by zero, or violation of a refinement predicate. This holds provided that extern signatures are truthful, `unsafe` code upholds the invariants it assumes, and the stack does not overflow. Implementations MUST be sound with respect to this guarantee.
- **Determinism:** Identical input and fuel configuration MUST yield byte-identical diagnostics ([DGN-5]). Different implementations MAY count fuel steps differently, so a program near a budget limit may be accepted by one implementation and rejected by another with `R0008`. This is the only permitted divergence in acceptance.
- **Availability:** Not applicable (language specification).
- **Compatibility:** Targets with 32-bit or 64-bit pointers, two's-complement integers, IEEE 754 floats, and either byte order (byte order affects only reinterpret casts). Programs MUST NOT require a hosted OS: bare-metal targets are supported, and the language needs no runtime beyond what the code itself calls through `extern`.
- **Concurrency:** 0.1.0 defines single-threaded semantics only. Threads created through `extern` code are outside the safety guarantee. The ownership and shared-XOR-mutable model is intended to admit Rust-style `Send`/`Sync` marker traits in a later version without breaking 0.1.0 programs.
- **Accessibility:** Diagnostics are plain text (or JSON) and MUST NOT rely on color alone. Any coloring is optional and implementation-defined.

---

## 6. Data Requirements

- **Input formats:** UTF-8 `.tuff` source files arranged as `<root>/common/**` and `<root>/<platform>/**`. Configuration inputs are listed in §3.1.
- **Output formats:** Diagnostics in text ([DGN-3]) or JSON Lines ([DGN-4]). A runnable artifact's format is implementation-defined and out of scope.
- **Specified data layouts:** primitives ([TYP-1]); arrays ([CMP-2]); slice and `Str` fat pointers, length first ([CMP-3], [CMP-5]); `CStr` thin pointer; trait-object fat pointer and vtable order ([CMP-7]); union tag, niche, and same-base layouts ([UNI-4]); `extern struct` C layout ([CMP-1]). Layouts of non-extern structs, tuples, and closures are implementation-defined.
- **Storage requirements:** None beyond the source files.
- **Retention policies:** Not applicable.

---

## 7. External Dependencies

- **Native libraries via `extern`:** the mapping of `extern <lib>` names to native artifacts, and linking, are implementation-defined ([EXT-1]).
- **Target C ABI:** `extern fn` calls and `extern struct` layouts follow the target's C ABI.
- **IEEE 754-2019:** float semantics.
- **Unicode:** scalar-value definition for `Char`, and code-point column counting.
- No other dependency is required. In particular, no SMT solver is mandated; implementations MAY use one internally if it decides exactly the logic of [SOL-1].

---

## 8. Constraints and Assumptions

### 8.1 Constraints

- Generics use square brackets, so that `<` is always comparison and `x[...]` is never indexing.
- There is no indexing operator. Element access is `*(&a + i)` with a bounds obligation.
- Integer arithmetic must be proven in range, with no wrapping or checked fallback operators in the language.
- There is no garbage collector, no implicit destructor, and no panic or abort primitive. Aborting is done through `extern`.
- `Type : Type` (a single universe). This is acceptable because Tuff does not use types as logical proofs.

### 8.2 Decisions derived while writing (consistent with confirmed answers)

These close gaps that were not discussed explicitly. Each follows from a confirmed decision:

1. `type X = T then f;` creates a **nominal** type ([ALI-2]). If it were a transparent alias, every `*mut T` would become linear.
2. Imports execute at their statement position ([MOD-4]). Runtime in-arguments must be evaluated before the module runs, and "imports first" holds when imports are written first.
3. A non-`Type` `in` value never affects type identity ([MOD-6]). This follows from `in let N : USize;` being a runtime definition.
4. Integer primitives do not satisfy `Add`/`Sub`/`Mul`/`Div`/`Rem`/`Shl`/`Shr`/`Neg` ([TRT-7]). Their obligations cannot be expressed through a fixed trait signature, and strict overflow proof would otherwise be bypassable through generics.
5. Floats do not satisfy `Ord` (NaN has no total order).
6. Closure capture modes are inferred Rust-style ([CLO-3]).
7. Mutual recursion among compile-time (total) functions is rejected ([TOT-1]). Loop measures are drawn from the loop condition's atoms, so measure search is deterministic.
8. A struct with its own `then` cannot be destructured outside its consumer ([LIN-3]), which keeps linear invariants intact.
9. Struct destructuring always names the type, so `let { ... } =` is unambiguously an import ([SYN-7]).
10. No compound assignment (`+=`), no labeled loops, no `for` loop, and no trait default methods, associated types, or supertraits in 0.1.0.
11. `()` is the value of `Void`.
12. Generic value parameters are runtime-dependent, not monomorphized ([FN-7]), so `malloc(SizeOf[I32] * n)` works with runtime `n`.

### 8.3 Assumptions

- The sole user is the language author, and there is no backward-compatibility burden before 0.1.0.
- An implementer has access to, or can build, a decision procedure for the logic in [SOL-1].

---

## 9. Acceptance Criteria

An implementation conforms if:

1. Every **Accept** program below is accepted (no error diagnostics; warnings allowed).
2. Every **Reject** program below produces at least the listed diagnostic code at the listed construct.
3. Diagnostics match §4.1 and §4.2 exactly (format, ordering, templates).
4. Execution of accepted programs matches §3.2 (spot-checked by the exit codes given).

Each program is a complete entry module unless noted. `extern let { abort } = extern c; extern fn abort() : Never;` is abbreviated as `ABORT`.

| Rule group | Accept | Reject → expected |
|---|---|---|
| LEX-1..3 (comments) | `/* a /* nested */ b */ 0` → exit 0 | `/* a /* b */ 0` → L0002 |
| LEX-6 (literals) | `let x = 0xFF_FFU16; 0` | `let x = 300U8; 0` → L0006 |
| LEX-10 (escapes) | `let s = "a\n\u{1F600}"; 0` | `let s = "\q"; 0` → L0004 |
| SYN-1 (semicolons, blocks) | `let x = { let y = 1; y + 1 }; x` → exit 2 | `let x = 1 let y = 2; 0` → P0001 |
| SYN-2 (parens) | `let x = if (true) 1 else 2; x` → exit 1 | `let x = if true 1 else 2; 0` → P0002 |
| SYN-3 (`=>` bodies) | `fn one() : I32 => 1; one()` → exit 1 | `fn one() : I32 { 1 } 0` → P0001 |
| SYN-4 (no indexing, instantiation) | `fn id[T](x : T) : T => x; let f : *(I32) => I32 = id[I32]; f(3)` → exit 3 | `fn id[T](x : T) : T => x; let f = id; 0` → T0004 |
| SYN-5 (precedence) | `1 + 2 * 3 == 7 && true` used as `if (...) 0 else 1` → exit 0 | `let b = 1 < 2 < 3; 0` → P0001 |
| SYN-7 (import form) | (module `m.tuff`: `out let a : I32 = 1;`) `let { a } = m; a` → exit 1 | `fn f() : I32 => { let { a } = m; a }; 0` → P0003 |
| BND-1 (mutability) | `let mut x = 1; x = 2; x` → exit 2 | `let x = 1; x = 2; 0` → O0005 |
| BND-2 (shadowing) | `let x = 1; let x = x + 1; x` → exit 2 | (linear `File` type) `let f = open(); let f = open(); close(f); 0` → O0002 |
| BND-3 (use before init) | `fn g() : I32 => k; let k = 1; 0` | `let a = b; let b = 1; 0` → N0009 |
| EVL-4 (loops) | `let mut i : I32 >= 0 && <= 3 = 0; while (i < 3) i = i + 1; i` → exit 3 | `let v = while (true) { break 1; }; 0` → T0001 |
| EVL-5 (Never) | `fn f(x : I32) : I32 => { if (x > 0) return 1; 0 }; f(5)` → exit 1 | `fn f() : I32 => { return true; }; 0` → T0001 |
| FN-2 (methods, ambiguity) | `struct P { x : I32 } fn get(this : *P) : I32 => this.x; let p = P { x : 4 }; p.get()` → exit 4 | two imported modules both export `fn get(this : *P) : I32`; `p.get()` → N0003 |
| FN-6 (shape inference) | `fn mk[L : USize](n : 4 * L) : USize => L; mk(4 * 3) as I32` → exit 3 | `fn mk[L : USize](n : 4 * L) : USize => L; mk(12); 0` → T0004 |
| FN-8 / UNS-1 (unsafe fn) | `unsafe fn u() : I32 => 1; unsafe { u() }` → exit 1 | `unsafe fn u() : I32 => 1; u()` → U0001 |
| CLO-1..4 (closures) | `let k = 2; let f = (x : I32 < 10) => x * k; f(3)` → exit 6 | (linear `File`) `let fl = open(); let c = () => close(fl); c(); c(); 0` → O0001 |
| MOD-3 (inputs) | (`lg.tuff`: `in let n : I32; out let m : I32 = n;`) `let { m } = lg { n : 7 }; m` → exit 7 | `let { m } = lg; 0` → N0007 |
| MOD-4/5 (instances) | (`c.tuff`: `in let n : I32; out let mut runs : I32 = 0;` …) importing `c { n : 1 }` twice runs it once | (`a.tuff` imports `b`, `b.tuff` imports `a`) → N0005 |
| MOD-7 (global in-borrow) | (`lg2.tuff`: `in let p : *global I32; out let m : I32 = *p;`) `let cfg = 5; let { m } = lg2 { p : &cfg }; m` → exit 5 | (`lg3.tuff`: `in let p : *I32;`, an in-borrow without `global` origin) imported with any argument → O0007 |
| MOD-8 (exit code) | `42` → exit 42 | `true` → T0015 |
| EXT-1..4 | `extern let { abs } = extern c; extern fn abs(x : I32 > -2147483648) : I32 >= 0; abs(-3)` → exit 3 | `extern fn abs(x : I32) : I32; 0` → N0010 |
| TYP-2/3 (literals, singletons) | `let z : 0 = 0; z` → exit 0 | `let z : 0 = 1; 0` → R0001 |
| CMP-1 (structs) | `struct P { x : I32, y : I32 } let p = P { x : 1, y : 2 }; p.y` → exit 2 | `struct P { x : I32, y : I32 } let p = P { x : 1 }; 0` → T0016 |
| CMP-2 (arrays) | `let a = [1, 2, 3]; *(&a + 2)` → exit 3 | `fn f(n : USize) : I32 => { let a : [I32; n] = [0; n]; 0 }; 0` → T0009 |
| CMP-3/4 (slices) | `fn first(s : *[I32]) : I32 => if (0 < s.length) *(s + 0) else 0; let a = [7, 8]; first(&a)` → exit 7 | `fn first(s : *[I32]) : I32 => *(s + 0); 0` → R0003 |
| CMP-7 (trait objects) | `trait Sh { fn n(this : *This) : I32; } struct P {} fn n(this : *P) : I32 => 5; trait Sh satisfies P; let p = P {}; let o : *Sh = &p; o.n()` → exit 5 | `trait E { fn same(this : *This, o : *This) : Bool; } ...; let o : *E = &p;` → T0018 |
| UNI-1/5 (unions, narrowing) | `struct Some { v : I32 } struct None {} let o : Some \| None = Some { v : 3 }; if (o is Some) o.v else 0` → exit 3 | same declarations; `o.v` without narrowing → T0014 |
| UNI-2 | union of 256 distinct empty structs | union of 257 → T0005 |
| UNI-4 (niche) | `SizeOf[*global I32 \| 0] == SizeOf[*global I32]` usable as a CT-known `true` | none (layout rule; verified by the accept case) |
| ALI-2 / LIN-1 (linear) | `struct H { fd : I32 } then close; fn close(this : H) : Void => (); let h = H { fd : 1 }; close(h); 0` | `...; let h = H { fd : 1 }; 0` → O0002 |
| LIN-2 (propagation) | `struct W { h : H } let w = W { h : H { fd : 1 } }; let W { h } = w; close(h); 0` | `trait Copy satisfies W;` → T0003 |
| LIN-3 (no destructure) | destructuring `H` inside `close` | `let H { fd } = H { fd : 1 }; 0` (outside `close`) → O0006 |
| LIN-5 (owning pointer) | `let p = malloc[I32, 1](SizeOf[I32] * 1); if (p != 0) { *(p + 0) = 1; free(p); } 0` | same without `free(p)` → O0002 |
| REF-1/2/5 (refinements) | `fn d(x : I32 > 0 && < 10) : I32 => x; let n = 5; d(n)` → exit 5 | `fn d(x : I32 > 0) : I32 => x; fn g(y : I32) : I32 => d(y); 0` → R0001 |
| REF-4 (subtyping) | `fn d(x : I32 > 0) : I32 => x; fn g(y : I32 > 5) : I32 => d(y); g(6)` → exit 6 | `fn h(y : I32 >= 0) : I32 => d(y); 0` → R0001 |
| REF-6 (return refinement) | `fn pos() : I32 > 0 => 1; pos()` → exit 1 | `fn pos() : I32 > 0 => 0; 0` → R0001 |
| REF-8 (floats) | `fn f(x : F64 > 0.0) : F64 => x; let y = 2.0; f(y); 0` | `fn g(x : F64) : F64 => f(x); 0` → R0001 |
| SOL-3.3 (early exit) | `fn s(a : *[I32], i : USize) : I32 => { if (i >= a.length) return 0; *(a + i) }; 0` | without the guard → R0003 |
| SOL-4 (decay) | guard, read, then mutate | `let mut n : I32 = 5; let k = n; if (k > 0) { n = 0; d(n) } else 0` (with `d(x : I32 > 0)`) → R0001 |
| SOL-5 (loop invariant) | `fn cnt(n : USize) : USize => { let mut i : USize <= n = 0; while (i < n) i = i + 1; i }; 0` | `fn cnt(n : USize) : USize => { let mut i : USize <= n = 0; while (i < n) i = i + 2; i }; 0` → R0001 (`i + 2 <= n` is not implied by `i < n`) |
| OBL-1 (overflow) | `fn inc(x : I32 < 2147483647) : I32 => x + 1; inc(1)` → exit 2 | `fn add(a : I32, b : I32) : I32 => a + b; 0` → R0002 |
| OBL-2/3 (division) | `fn q(a : I32, b : I32 > 0) : I32 => a / b; q(6, 3)` → exit 2 | `fn q(a : I32, b : I32) : I32 => if (b != 0) a / b else 0; 0` → R0005 |
| OBL-4 (shift) | `fn sh(x : U32, n : U32 < 32) : U32 => x >> n; 0` | `fn sh(x : U32, n : U32) : U32 => x >> n; 0` → R0006 |
| OBL-6 / CST-1 (casts) | `let x : I32 = 200; (x as U8) as I32` → exit 200 | `fn c(x : I32) : U8 => x as U8; 0` → R0007 |
| CST-1 (invalid cast) | `true as I32` → exit 1 | `let p = &1; let n = p as USize; 0` → T0012 |
| DEP-1/3 (dependent types) | `fn M(n : USize) : Type => [I32; n]; let a : M(2 + 1) = [1, 2, 3]; 0` | `let a : M(2) = [1, 2, 3]; 0` → T0001 |
| PUR-2 (impure in type) | `fn sz(this : *[I32]) : USize => this.length; fn g(a : *[I32], i : USize < a.sz()) : I32 => *(a + i); 0` | `let mut g : USize = 0; fn bad() : USize => g; fn h(i : USize < bad()) : I32 => 0; 0` → T0007 |
| TOT-1 (totality) | `fn T(n : USize) : Type => if (n == 0) I32 else T(n - 1); let x : T(3) = 1; x` → exit 1 | `fn T(n : USize) : Type => T(n); let x : T(3) = 1; 0` → T0008 |
| TOT-3 (fuel) | as above with `T(1000)` | `T(10000000)` under default fuel → R0008 |
| OWN-1 (moves) | `struct B { v : I32 } fn take(b : B) : I32 => b.v; let b = B { v : 1 }; take(b)` → exit 1 | `...; take(b); take(b)` → O0001 |
| OWN-4 (Copy) | `struct C { v : I32 } trait Copy satisfies C; let c = C { v : 1 }; let d = c; c.v + d.v` → exit 2 | `struct C { v : *global mut I32 } trait Copy satisfies C;` → T0003 |
| BOR-2/3 (aliasing, NLL) | `let mut x = 1; let r = &mut x; *r = 2; let s = &x; *s` → exit 2 | `let mut x = 1; let r = &mut x; let s = &x; *r = 2; *s` → O0003 |
| BOR-4/5 (origins) | `fn first(a : *[I32; 2]) : *a I32 => a + 0; let arr = [1, 2]; *first(&arr)` → exit 1 | `fn first(a : *[I32; 2]) : *I32 => a + 0; 0` → O0008 |
| BOR-5 (outlives) | returning a borrow of a parameter's pointee | `fn dang() : *global I32 => { let x = 1; &x }; 0` → O0004 |
| BOR-6 (mutable globals) | `let mut G = 0; fn bump() : Void => { G = G + 1 }; ...` (with `G` refined to make `+ 1` provable) | `let mut G : I32 < 10 = 0; fn w() : Void => { G = 0; }; let r = &G; w(); *r` → O0003 |
| TRT-2/3 (satisfaction) | explicit vtable: `trait Sh satisfies P as { n : other };` | `trait Sh satisfies P;` with no `fn n(this : *P) : I32` → T0011 |
| TRT-4 | single satisfaction | two `trait Sh satisfies P;` → T0010 |
| TRT-5 (bounds) | `fn twice[T : Sh](x : *T) : I32 => x.n() * 1; 0` (with `n` refined to make `* 1` provable) | calling `twice(&q)` where `Q` doesn't satisfy `Sh` → T0003 |
| TRT-7 (operators) | `struct V { x : F64 } fn add(this : V, o : V) : V => V { x : this.x + o.x }; trait Add[V, V] satisfies V; let v = V { x : 1.0 } + V { x : 2.0 }; 0` | `fn s[T : Add[T, T]](a : T, b : T) : T => a + b; s(1, 2); 0` → T0003 (I32 does not satisfy Add) |
| PLT-2 (expect/actual) | `common/t.tuff: out expect fn now() : U64;` and `linux/t.tuff: actual fn now() : U64 => 0;` | the `linux` actual is missing for `--platform linux` → X0001 |
| PAT-1..3 (match) | `let x = match (true) { case true => 1; case false => 2; }; x` → exit 1 | `let x = match (true) { case true => 1; }; 0` → T0002 |
| PAT-3 (guards don't count) | `fn f(n : I32 >= 0) : I32 => match (n) { case 0 => 0; case (I32 > 0) => 1; }; 0` | `... match (n) { case 0 => 0; case m if (m > 0) => 1; }` → T0002 |
| PAT-4 (`is` refinement) | `let y : I32 = 3; if (y is (I32 > 0)) d(y) else 0` → exit 3 | `d(y)` without the test → R0001 |
| UNS-1 (unsafe scope) | `unsafe { let p : *global I32 = &G; *(p + 1) }` compiles (UB at run time is allowed by the spec) | `let a = [1]; let p = &a; let e = p + 0; let f = e + 1; 0` → U0001 |
| W0001..W0005 (warnings) | `let _x = 1; 0` → no W0001 | `let x = 1; 0` → W0001 (program still accepted) ; `unsafe { 0 }` → W0005 ; `if (true) 0 else 1` → W0004 ; `return 0; 1` inside fn → W0003 |
| WRN-1 | `deny W0001` with `let _x = 1; 0` → accepted | `deny W0001` with `let x = 1; 0` → rejected, W0001 at severity error |
| DGN-3/4/5 (format) | Text and JSON of `let x = 300U8; 0` match [DGN-3]/[DGN-4] exactly, at `1:9`–`1:14` | — |

---

## 10. Open Questions

None.
