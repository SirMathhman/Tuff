# Tuff Architecture

This document describes the architecture Tuff, a statically checked language interpreter written in TypeScript on Bun, is working toward. It records the target design and the remaining risks, not finished work.

## Definitions

- **Source**: Tuff text, plus a name used to report locations.
- **Comment**: `//` runs to the end of the line and `/* */` runs to its close without nesting. A comment is trivia wherever tokens appear and yields no token; there is no doc-comment form, and an unclosed `/*` is a located syntax error.
- **AST**: Plain syntax data. Every node carries a source span. The AST is immutable after parsing; every fact a later stage decides belongs to that stage's output, never written back onto a node.
- **Member read**: `base.name` selects a struct field or a string's length. It yields a value; the read expression is not itself a place.
- **Symbol**: The identity of one declaration. Shadowing makes a new symbol.
- **Place**: A storage location: a symbol, dereferenced zero or more times, or indexed once. Writes only through `=` reach a place.
- **Flow graph**: Basic blocks of instructions over places, with explicit borrows, moves, writes and drops.
- **Diagnostic**: A structured error with what happened, why, and how to fix it, plus a stage code and, when it locates source, the source name and span.
- **Host**: The program embedding Tuff. It bounds its own time, memory and stack; the language sets no limits of its own.

### Types and values

- Types are static: the integer widths, the float widths `F32` and `F64`, `bool`, `Char`, `[T; N]`, `(T, U)`, `(T) => R`, `&T`, `&mut T`, a slice `*[T]` or `*mut [T]`, and an internal no-value type. A variable's type never changes.
- Conditions are `bool` only. Ordering needs numbers or chars. Comparisons do not chain. `==` on references asks whether they share a target.
- `&&`, `||`, and `!` combine and negate bools; a non-bool operand is a static error. `||` is looser than `&&`, both looser than comparisons, and `!` a prefix beside negation. Both strategies short-circuit, reaching a diverging operand identically.
- A `let` annotation demands that type: unsuffixed literals and arithmetic adopt its narrow width; conflicting widths are errors.
- `is` tests a static type against a name — `Bool`, `Int`, an array shape `[name; length]`, a slice shape `*[name]`, a literal type, or pointer levels (`*`, `*mut`) over one — folding statically; a mismatch is false. `|` joins names into one test, true when any member matches. Annotations share the grammar; only they accept function shapes.
- Type names come from one shared table every stage consumes: the grammar accepts exactly its names, plus struct and type-alias names declared in the program. A name known to one stage but not another is a soundness hole.
- A program's result is its exit code: `Bool` maps to 0 or 1, `Char` to its code point; ending without a value exits 0, and references, arrays, slices, structs, tuples, and functions cannot be results.

### Integers

- Ten integer widths (`I8`–`U64`, `ISize`, `USize`) are first-class scalars: suffixed literals declare their width; unsuffixed ones adopt their operation's demand. Mixing widths or out-of-range values are errors. Array and slice indices and string lengths are `USize`, and a `.length` demands that width of the literals beside it.
- Numbers are safe integers; division truncates; no negative zero. Every value of a width lies inside it. `ISize` and `USize` are distinct from `I64` and `U64` but share their range for now; all four are bounded by the safe-integer range.
- `Int` is only the supertype `is Int` tests. No value has it, annotating with it is an error, and an unsuffixed number nothing demands a width of is `I32`.
- `max<T>()` and `min<T>()` are the limits of width `T`, identical to suffixed literals.

### Floats

- `F32` and `F64` are first-class scalars like the integer widths. A fractional literal (`13.0`) or a float suffix (`13.0F32`) marks the float family, and unsuffixed float-form syntax computes in the default `F64`. An integer-form unsuffixed literal adopts any numeric width, so `13.0F64 + 1` is lawful.
- The two widths are distinct only to the static type system: the runtime holds both as the host's double and `F32` never rounds to single precision. They promise compatibility, `is` tests, and adoption, never runtime precision.
- Mixing is strict Rust-style. A float-form literal enters only a float width, so pairing it with an integer width, or two float widths, is a static error. `is Int` tests the integer widths alone, never the floats.
- Float arithmetic has no width to leave: an overflowing result stays a legal value, `/` keeps its quotient's fraction, `%` is the float remainder, and there is no negative zero. Only the proven-nonzero divisor rule binds; no overflow or quotient proof applies.

### Proven arithmetic

No checked program divides by zero or leaves a width. `/`, `%`, `+`, `-`, `*`, negation and their compounds are accepted only with proof. A constant expression is its own proof — written in place, or folded through immutable bindings — and is an error when any step leaves the width or the safe-integer range. Otherwise an enclosing `if` must guard the then-branch:

- `b != 0` for division by `b`.
- `a <= max<T>() - b` for `a + b`, with `b` not negative.
- `a >= min<T>() + b` for `a - b`, with `b` not negative.
- `a <= max<T>() / b` for `a * b`, with `a` not negative and `b` positive.
- `a != min<T>()` for `-a`.

Not negative means a constant, an unsigned type, or a `b >= 0` guard. A guard names variables and constants only; it holds until a named variable is assigned or mutably borrowed, and a loop drops it for every variable the loop writes. Signed `min / -1` leaves the width, so signed `a / b` also needs `b` not negative or a constant other than -1, or `a != min<T>()`. The type stage alone decides proofs; the run-time re-checks none of them, because it is total.

A guard comparing a variable with any constant also narrows that variable's range, and a `while` condition's guards hold inside its body. Ranges, from guards and declared conditions, prove any of these operations whose every possible result is safe; only a mutable initializer's value fails to narrow.

#### Proven indices

Every index must be proven below its array's length, from a literal, a folded constant, a range, or a guard `i < xs.length`. A slice has no compile-time length, so each slice index needs a guard `i < s.length` on the same variable. A string of proven length indexes the same way, below its code-point count; a guard against its `.length` proves nothing, for the read does not fold. A guard holds only until its variable or slice is assigned, directly or through a reference. Because the checker proves every index before compilation, no run-time bounds check remains and the generated code indexes directly. Reading a slice's length is an access, so a live reference to the slice conflicts with it. A USize known below a slice's length may be incremented by one, since every length fits in USize.

### Conditions on types

An integer type may carry comparisons with a constant, such as `I32 != 0`, and `&` joins several that must all hold, as in `I32 > 0 & I32 < 4`. Both sides of `&` must name the same type, and the order of joined conditions never matters. Parentheses group them under a pointer, as in `*mut (I32 > 0 & I32 < 4)`. The conditions are part of the type and may stand in every type position: bindings, parameters, returns, fields, elements, references and function types.

- A value enters a conditioned place only when a constant, its range or a guard proves the condition.
- Every write is checked. A mutable reference must not allow a write that breaks the condition.
- A function type keeps its parameters' and result's conditions, so using a function as a value loses nothing.
- A condition no value of the width can meet is an error.
- Conditions belong to places. A value read from one has the bare width, with the condition kept as its range; a demanded width never carries a condition into an operation's result.
- A value that cannot be written back through, such as an immutable reference or slice or a copied array or tuple, may forget a condition. Anywhere else nested conditions match exactly, and no condition implies another.

One compatibility function decides whether a type may stand where another is expected. Every site uses it, including branch and arm joins.

### Literal types

A suffixed integer literal written where a type is expected — `100U8` after `is` or `:` — names a literal type: the width whose every value equals that literal. It denotes exactly the type the condition `U8 == 100` denotes, so every annotation position reuses the condition proofs unchanged, and an unsound literal such as `300U8` is rejected as a condition no value of the width meets.

- A literal type stands wherever a type name stands: bindings, parameters, returns, fields, array and slice elements, and `is` tests.
- Only an integer width carries one. A float-form literal or an unsuffixed number names no type.
- `is` against a literal type folds the operand's value, not only its width. A constant operand compares directly; otherwise the operand's range must pin the value to the literal or rule it out.
- A value neither proven nor ruled out — a parameter, or a mutable binding no guard pins — is a static error, because the checker folds the test once and runtime values carry no types.
- Pointer levels, array shapes and slice shapes do not combine with a literal type in an `is` test. Each is rejected rather than silently dropped, since dropping it would fold the test from a shape the program never wrote.

### Expected widths

A demanded width flows downward through every value construct — blocks, `if`, `else if` chains and `match` arms — so wrapping an expression in braces never changes its type. A narrow width demanded by one branch or arm is adopted by unsuffixed arithmetic in its siblings. One function propagates the expected type; no construct tests the syntax kind of its branches to decide whether adoption applies.

### Characters

- A character literal writes one Unicode code point in single quotes, with the basic escapes `\n`, `\r`, `\t`, `\\`, `\'`, and `\0`.
- `Char` is a standalone scalar: two chars compare with equality and the ordering operators, while arithmetic on them and mixing them with integer widths are static errors.
- The runtime stores a char as its code point, which fits the U32 range; that representation is an implementation detail, never an interop path with `U32`.
- Chars cross composite boundaries like other scalars: annotations, array elements, tuple elements, struct fields, and `is Char` tests all accept them.

### Strings

- A double-quoted literal decodes at lex time (the character escapes plus `\"`; the empty string is legal), holding Unicode code points.
- `Str` is a pointee, not a writable scalar: a bare `Str` annotation is a static error, and neither it nor a mutable reference can fill an array element, tuple element, or struct field.
- A string literal denotes an immutable string handle, statically `&Str`, obtained without `&`: its storage is the literal's own, and `&s` refers to the handle, not the string.
- `.length` is the only member: it yields a `USize` count, the code points of a string or the elements of an array or slice. Any other member is a static error; ordering stays an error; `==` and `!=` compare content.
- `*Str[N]` pins a binding to a string of N code points: the initializer must be a literal or immutable let folding to one, direct writes re-prove it, and `&mut` to the binding is refused. Every other position rejects the suffix.
- Strings of proven length — pin, folded let, or literal — index by code point: a below-length index reads a `Char`; writes stay errors.
- Handles cross the call boundary like references: parameters and caller-derived returns work, and a returned literal is a value, not an escaping reference, since a handle carries no dangling storage.
- Surfaces a handle cannot cross yet — tuple elements, annotations, struct fields, and program results — report ordinary rejections. Array elements cross as `*Str`. Slicing waits on member reads becoming typed places.

### Structs

- `struct Name { [mut] field : T, ... }` declares a named record of plain scalar fields. References, arrays, tuples, pointers, function types, and nested structs are rejected as fields; duplicate struct names or field names are static errors.
- Declarations enter one flat registry collected before checking begins, so they may appear in any order and inside blocks, like functions. Used as a statement, a declaration has no value.
- A declared name serves both as an annotation and as a literal prefix: `Point { x : 3, y : 4 }`. A literal must write each declared field exactly once, entries adopt their field's width like assignments, and an unannotated `let` infers its type from the literal's name.
- Structs have value semantics like arrays: reading copies the record, never aliasing. Writing a field requires `mut` on both the variable (`let mut`) and the field definition.
- A struct name is disjoint from the base type names: declaring a struct named `Char`, `Int`, or any width is a static error, because a base name never resolves against the struct registry.
- Structs cross the call boundary by value — a parameter receives a copy of the record, a result copies out — while references, nesting, whole-record comparison, and program results still get ordinary diagnostics; whole-record comparison reports `type.structUnsupported`.

### Generic structs

- `struct Name<T> { ... }` declares a generic struct: parameters scope the field annotations under the same freshness rules as functions and aliases, and a field may stand in one of them.
- Instantiation is explicit everywhere — `Pair<I32> { ... }` at a literal, `let p : Pair<I32>` at an annotation — and a bare use of a generic struct is a static error. Arguments are bare type names only, and each resolves to a scalar type or an enclosing function's type parameter: a field holds a scalar, so a reference, array, tuple, function, or struct cannot stand in a parameter.
- An instantiation is its own type: `Pair<I32>` and `Pair<U8>` never unify, and diagnostics render the written arguments. Field reads, writes, and compound writes substitute the instantiation's arguments into the field's declared type at the one place a field resolves; struct values keep value semantics.
- The boundary rules carry over: an instantiation crosses the call boundary by value like its plain struct, and nested struct fields are still rejected.

### Type aliases

- `type Name = Annotation;` declares a pure alias: the name is the annotation it names. It carries no run-time shape and has no value as a statement. Aliases collect before anything reads an annotation, so order never matters, and the registry must be acyclic — a recursive alias is a static error.
- One expansion decision serves every reader: signatures and struct fields expand aliases before their boundary rules run, so an alias naming a struct or array crosses a signature and is rejected under its expanded name as a field. A resolved alias is its target: adoption, comparisons, and diagnostics see through it.
- A condition written at any hop of a chain, or at the use site — including after an instantiation — holds on the expanded type.
- An alias name rides the struct-name gates: it is usable wherever a struct name parses, and is rejected in `is` tests, array-element positions, and width limits.
- `type Name<T> = Annotation;` declares a generic alias. Parameters follow the function's freshness rule, every use names every argument (`Pair<I32>`), a bare or short use is a static error, and arguments are bare type names only. Substitution is by name before resolution: an argument naming an enclosing function's parameter resolves there, and a target never captures enclosing parameters.
- Collisions are errors in both directions: an alias against a base name, another alias, or a struct. Alias names and function names coexist, one namespace each.

### Tuples

- `(T, U, ...)` is a fixed-length heterogeneous group of at least two elements; `(3)` stays a parenthesized expression. A read names one element directly — `t.0` — and every index is checked statically against the element count.
- An element may be any type except a reference: a scalar, an array, a struct, a nested tuple, or a function value. An annotation demands widths and unsuffixed literals adopt them recursively at every depth; unannotated, each element infers independently.
- Tuples have value semantics like arrays and structs: reading copies element-wise at every nesting depth. Element writes (`t.0 = 5`, `t.0 += 1`) need `mut` on the variable, and compound writes require numeric elements.
- Surfaces a tuple cannot cross yet — function signatures and returns, references, whole-tuple comparison, and program results — get ordinary rejections, and whole-tuple comparison reports `type.tupleUnsupported`. `is` does not test tuple shapes, and writes reach only the top level: nested element writes wait on element addressing in the flow graph.

### Arrays and slices

- **Arrays**: `[T; N]`: one shared element type, a scalar or `*Str` handle, positive length, value semantics: reading copies. Indexed writes need `mut`; every index must be proven below the length, from a literal, a range, or a guard `i < xs.length`. Arrays cross the call boundary by value — a parameter receives a copy, a result copies out — so slices remain the way to share storage; whole-array comparisons and program results report `type.arrayUnsupported`.
- **Slices**: `&array` borrows the array's storage as `*[T]` for reading; `&mut array` yields `*mut [T]`, which also writes through. A slice has no compile-time length, so each index needs a guard `i < s.length` on the same slice, and slices compare by identity.
- **Width inference**: an unannotated array literal's element type is the join of its elements' own types under the compatibility function — a char literal `Char`, a string literal a `&Str` handle — while unsuffixed numerics adopt the shared width; a later slice binding (`let s: *[I32] = &array`) or annotated index read (`let y: I32 = array[0]`) narrows it, the first demand winning, and a conflicting kind or width or an unmodeled demand site stays an ordinary error.
- **Surfaces**: `&` on a slice yields a reference to the slice (`&*[T]`), so nested slice shapes have no construction path yet; slice elements are scalars or `*Str` handles, and other element shapes get ordinary rejections.

### Statements and values

- Declarations, assignments, `while`, `for`, and `if` without `else` have no value.
- A `;` discards a value. A block used as a value needs a tail expression, and a nested value construct in tail position counts.
- `else if` chains are ordinary nesting, with or without a final `else`. A dangling `else` binds to the nearest `if`.
- An unbraced `let` as a branch or loop body is a syntax error.
- Every place that accepts `=` also accepts the compound operators.
- `match` is a value construct: `match (scrutinee) { case pattern => value; ... }`. The first arm whose pattern matches produces the value, every arm ends with `;`, and all arms share one type.
- Patterns are scalar literals and `_`; the literal set spans every scalar kind — integer widths, float widths, `bool`, and `Char`. The ideal is compile-time exhaustive coverage of the scrutinee type's domain; duplicate and unreachable arms are diagnostics, never silent.

#### Loops

- A `for (name in target)` loop iterates an array or slice in order, binding `name` to a copy of each element as an immutable value; the body runs once per element, and the loop's internal index is proven below the target's length by construction, so no guard applies.
- `break` exits the innermost enclosing loop — a `while` or a `for` — from anywhere in its body and has no value. Outside any loop it is a static error, a call boundary never carries a break outward, and no value construct may contain it.
- `continue` skips to the next iteration of the innermost enclosing loop — a `while` or a `for` — from anywhere in its body and has no value. Outside any loop it is a static error, a call boundary never carries a continue outward, and no value construct may contain it.

### Functions

- A declaration reads `fn name(p : T, ...) [: R] => expr`: one expression-bodied function in the flat namespace every stage shares. Declarations may appear in any order and inside blocks, may recurse, and duplicate names are static errors.
- An anonymous function `(params) [: R] => expr` is a value wherever an expression stands. Its body captures surrounding names by value (a copy taken at creation) and refuses to write or borrow them; references and slices cannot be captured, a string handle excepted as a value.
- The return annotation `: R` is optional. Omitted, the checker infers `R` from the body: any path that pins a concrete type makes it inferable, recursion anchors on pinned paths, and an unpinned body requires the annotation (`type.returnTypeUnknown`). Checking ends with every signature concrete — a placeholder never reaches lowering, borrowing, or execution.
- A named body sees only its parameters, the builtins, and other functions: a recursive call re-enters one lowered region that has no single outer scope, so it captures nothing.
- Each argument adopts its parameter's demanded width like a `let` initializer, and arity must match exactly.
- Only caller-derived references and slices may be returned: body-created storage ends with the frame, so returning it is `type.referenceEscape`. Reference and slice arguments share the caller's storage, so writes through them reach the caller. Arrays and structs cross by value, never sharing storage.
- Calls execute as frames nested inside the caller. There is no call-depth cap: runaway recursion runs until the host's stack runs out.

### Generic functions

- `fn name<T, U>(...)` declares type parameters scoped over the whole signature and body: any annotation may name one, pointer levels and slice elements included. A parameter name must be fresh — base, struct, and alias names are already taken — and duplicates are errors.
- Every call names every type argument: `name<I32, F64>(...)`. Nothing is inferred, and arity is checked both ways. A bare call is lawful only for recursion, which defaults to the function's own parameters. A non-generic callee, and a call through a stored function value, rejects type arguments.
- The body is checked once per signature as a symbolic region: a parameter stands as a symbolic kind, and each call site substitutes the type arguments it writes — resolved through the shared annotation leaf — into the parameter and result types. One lowered region serves every instantiation.
- The body is strict: an operation on a parameter-typed value is rejected, because a parameter names no width and no proof can hold. Bodies are limited to identity, copy, return, passing, indexing, and field access. No condition stands on a parameter.
- Type arguments are bare type names only — base names, widths, plain alias names expanded — never pointer, array, or tuple shapes. `is` tests reject a parameter name exactly as they reject a struct name.

### Function values

- A bare function name denotes the function itself, a value of its own signature type; using it as a value needs no annotation.
- `(T, U) => R` is the function-type annotation: the group's elements are the parameters, the type after `=>` the result, and `() => R` the zero-parameter form. Without `=>` a parenthesized group stays a tuple. The grammar is fully recursive: parameters and results accept any annotation, nested function types included.
- Function values pass as arguments, return from functions, store in variables, and reassign only among same-typed values; `==` asks whether two values denote the same function. A variable shadows a function name in reads and calls alike.
- A call through a variable checks arity and argument widths against the stored signature: the runtime resolves a stored name through the same flat function table every stage shares, and calls an anonymous function's value directly. A callee is always a plain name, never an index, a field, or another call's result.
- Signature rules flatten nested function annotations, so tuples stay rejected at every depth; width mixing follows the scalar rule, so an `I32`-parameter function never satisfies a `(I32) => I32` annotation.
- Surfaces a function value cannot cross yet — struct fields, array elements, `is` tests, and program results — report ordinary rejections.

### Builtins

- A builtin is a name the language provides without a declaration. Today exactly one exists: `args`.
- `args` is host-provided: statically an immutable slice of string handles, `*[*Str]`. Its length is a run-time fact — one plus the number of arguments the host passed — so its indices need a guard like any other slice. Its first element is a placeholder program name.
- A builtin is visible everywhere a declaration does not shadow it, including inside function bodies. Every stage applies one visibility rule; a builtin one stage resolves differently from another is a soundness hole, not a corner case.
- A host owns a builtin's contents: the program reads them, and nothing else crosses that boundary.

### Borrowing

- `&r` refers to `r` itself, even when `r` holds a reference. On an array, `&` yields a slice borrowing that array's storage instead.
- A reference cannot outlive its target; a slice's array likewise outlives the slice.
- At any point a variable has either one live `&mut` or any number of live `&`. A borrow ends at its last use.
- `&mut` references move when copied. Moving one out through a dereference is rejected.
- Writing through a path requires every reference on it to be `&mut`.
- A `lifetimes name { ... }` block declares a lifetime for the statements inside it, nested blocks included. A pointer in any type position may be tagged with a name in scope, as in `*name I32` or `*mut name I32`; the parser rejects any other tag.
- Tags never change type identity: `*name I32` is `*I32` for equality. A function's result may carry only tags that one of its parameters carries; the signature is otherwise rejected.

### Invariants

- No stage throws. Every failure is a `Result` carrying a diagnostic.
- Every program that passes checking runs without type, name, or reference errors. Only the host's own limits can fail a checked program at run time.
- Each fact is decided once. Later stages consume it and never re-derive it. A fact travels in the stage's own output — a checked-value record, a flow-graph instruction, a lowered node — not as a field written back onto the AST.
- Work and memory for every stage are bounded by a stated function of source size.
- The language has no loop cap and no call-depth cap. Limits belong to the host.

## Structure

Source passes through one-way stages. Each consumes only the previous stage's output.

| Stage   | Module     | Produces                        |
| ------- | ---------- | ------------------------------- |
| Lex     | `syntax/`  | Tokens with spans               |
| Parse   | `syntax/`  | AST                             |
| Resolve | `resolve/` | AST with names bound to symbols |
| Type    | `types/`   | Types for every expression      |
| Lower   | `ir/`      | Flow graph with explicit places |
| Borrow  | `borrow/`  | Acceptance or a diagnostic      |
| Execute | `runtime/` | Exit code                       |

Lexing and parsing split into separate files so each can grow inside the size limits.

Shared leaves — `result`, `diagnostic`, and the type-name table — import nothing from the stages. Only the public entry point imports every stage, sharing one front end between the two strategies and cross-checking the interpreted result against a compiled one. The compiler emits a JavaScript function body from the checked AST and the facts the checker records beside it — folded `is` tests, borrowed-cell bases, string bases, and float-division sites — so generated indexing, field reads, and calls are plain JavaScript; the evaluator derives the steps from the value model, reading those division sites, tied by parity tests. argv reaches the generated code through a runtime namespace the boundary builds per execution. The boundary catch reports a host stack exhaustion or internal fault as a diagnostic; the interpreter, generated code, and constant fold share one arithmetic definition and the copy helper.

### Module responsibilities

- **Syntax** decides grammar only, never whether a branch has a value. It may reject words that cannot begin a construct, but legal type names come from the shared table. The lexer decodes a literal and records its span; only the checker decides what type it denotes.
- **Resolve** owns scoping and shadowing, so no later stage looks up a name by string.
- **Types** owns type rules and mutability, and resolves omitted return annotations before any lowering begins. Types are interned, so equality is constant time.
- **Lowering** owns evaluation order and the meaning of places, the single definition shared by borrow checking and execution. Each function body lowers once into its own entry/exit region that call sites stitch into the same graph, so borrow rules apply across calls with no second analysis.
- **Borrow** works only on the flow graph: liveness, then loan and move dataflow. It knows no syntax.
- **Runtime** executes the flow graph with indexed local slots. It trusts the checker and holds no type casts the IR could express.

A member read is checked from the base's static type through one place resolver, never from syntax. Every stage dispatching on a read consults that resolver, so a base shape cannot split stages.

The command-line runner is the reference host: it resolves a program from `--eval`, a file, or piped standard input, forwards arguments to builtin `args`, prints the result or a located diagnostic, and maps failure to an exit code. Every host owns that boundary, and no stage imports one.

### Proofs

A proofs module beside the type stage owns what guards establish and when a write undoes it. Its rules read checked types and places, and a new way of writing a variable must fail to compile until proofs handle it. A value's range is part of its checked record, produced once in evaluation order. No proof computes a range from syntax not yet checked, or recomputes one later. Proofs follow run-time evaluation order, including an assigned value running before its target's index; lowering states that order once, and checking and execution both consume it.

### Dependency direction

Imports form a directed acyclic graph. Recursion inside one file is fine. When a recursive walk spans several files (expressions, statements, control flow), the dispatcher is passed in through the context rather than imported back. A decision several files share lives once — a predicate beside the AST, a fact type in a leaf module — never re-derived per stage.

### Diagnostics

One module defines the diagnostic codes and one constructor per code, requiring context, reason and fix. The formatter in `src/diagnostic/format.ts` turns spans into line and column with a source excerpt. Callers branch on codes, never on message text.

### Tooling and tests

`bun run check` gates lint (zero warnings), the doc linter, format, types and tests. Lint enforces file, function and complexity limits. The doc linter (`bun run doccheck`) checks every markdown file against the rules this document lives by: no section exceeds 250 visible words, no list exceeds ten items, and no diagram is hand-made — a diagram is rendered to an image and linked. No linter expresses a directory limit, so folder sizes are reviewed by hand: every folder holds at most ten direct files, grouped by responsibility once exceeded. All tests live in `tests/`, covering modules and end-to-end behavior; the CLI is tested as a spawned process, asserting exit codes, streams, and diagnostics.

## Potential Problems

- **Lifetime tags**: Only signatures are checked; no flow analysis relates tags to borrows, so a body may return one lifetime's value tagged as another the signature carries.
- **Superlinear checking**: `&mut` borrows or references spanning many blocks cost quadratic time; bit sets reduce it.
- **Two definitions of meaning**: The runtime walks the AST while the checker analyzes lowered code; facts both decide are defined twice — a soundness hole. Duplicates: `args` visibility; function values' name fallback; storage stepping — checker-recorded for emission, value-model-derived by the evaluator. Define each once.
- **Stack depth**: Parser, checker and evaluator recurse without a nesting budget; only the host bounds the stack.
- **Loan precision**: Loans merge as "may" facts, rejecting some safe programs; relaxations need branch and loop tests.
- **Interprocedural origins**: The escape gate assumes reference parameters are caller-derived; a laundered body-local one slips past, caught by borrow dataflow. Merge per-call-site origins.
- **Dynamic-call blindness**: Calls through function values stitch no flow-graph instruction, so two `&mut` references can alias one variable undetected; until indirect calls reach the graph, they cannot return non-handle references.
- **Value-construct uniformity**: Every value construct must lower identically; a skipped result-temporary path lets borrows escape undetected, and unwinding transfers must reach every construct.
- **Inference anchoring**: Absorption anchors from any path, so order cannot decide acceptance; a placeholder adopting a demanded shape can still mismatch far from its declaration — report conflicts at their source.
- **Proof by pattern**: Guards are matched by written shape, so equivalent conditions prove nothing; elements, fields and dereferences cannot be named.

## Security Concerns

Tuff source is untrusted input. It can consume the host's CPU, memory and stack, and nothing else: there is no file, network, process or `eval` access, and none may be added without an explicit host-granted capability.

The builtin `args` is the one path by which a host hands data into a program. Its contents are the host's own argument list — trusted host data, never source text — and a host that forwards values it did not choose must treat them as data the program reads.

Controls the host should have:

- A source-size limit applied before lexing.
- A single fuel budget covering checking and execution, so nested loops and costly programs stop; no per-language limit does this, since the language deliberately sets no loop cap, no call-depth cap and no nesting budget.
- Bounded memory for analysis.

The boundary catch exists and reports an internal fault or a host stack exhaustion as a diagnostic. Missing today are the size limit, the total budget and the memory bound. Until they exist, run untrusted programs in a separate process with time and memory limits.

The compiled path runs generated code through the host's function constructor: the generated code accesses only the runtime namespace and the compiled body, never source text, and its execution must sit behind the boundary catch.

Diagnostics may quote source text. A host that forwards them to a log or a model must treat them as untrusted data.

## Performance

- Borrow analysis is the likeliest hot spot (see Potential Problems).
- Inference re-lowers every unpinned body once per round, so long dependency chains repeat whole-body work until types resolve; dependency-ordered resolution lowers each body once.
- Name lookup through scope chains disappears once symbols map to slots.
- Dispatch over the flow graph is enough until profiling shows otherwise.
- Reading an array, struct, or tuple copies its storage — tuples copy recursively at every nesting depth: loops should index elements, which touch storage, while whole-record assignment copies all of it. Array and struct arguments copy at every call, so hot loops pass elements, fields, or slices instead.
- `.length` and a proven-length index each walk the string's code points: hoist them out of loop conditions.

## Future Work

### Functional requirements

1. Composites crossing boundaries — tuples (arrays and structs cross by value; slices cross as parameters and caller-derived returns): parameters, returns, comparisons, and references into elements or fields — once element and field addressing live in the flow graph; strings follow with slicing, content equality, iteration, and indexing beyond a proven length.
2. Replace guard patterns with value-range analysis over the flow graph: facts attach to places, flow along edges, merge at joins and die at writes, so any condition implying a bound proves it. The same ranges prove an index inside a known array length.
3. A pinned '*Str[N]' length proves like every other written fact: the binding's `.length` reads fold statically, and the length feeds guards and ranges, so a written fact benefits the program, not only its own enforcement.

### Nonfunctional requirements

1. Separate name resolution, typing and lowering.
2. Execute the flow graph instead of the AST, adding element and field addressing so one definition of places — indexed elements and member reads alike — serves borrow analysis and execution, with a pooled string table giving handles real storage. The node-keyed facts become instructions there.
3. Host-side fuel and size budgets, owned by the embedding host rather than the language.
4. The runner stays one host among many (each owning input resolution, resource bounds, and diagnostic rendering).
5. One signature table shared by every stage that mentions functions: function values resolve by name today; indirect calls need flow-graph form so borrow analysis sees dynamic call sites, and a callee should accept any value expression, not only a plain name.
6. A language reference stating the rules under Definitions with examples.
7. A random-program generator running accepted programs on an interpreter that tracks reference validity and width ranges, to look for checker holes.
