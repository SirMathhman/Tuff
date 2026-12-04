# Tuff Architecture

Target architecture for Tuff, a small interpreter written in TypeScript and run with Bun. This document describes where the project is heading, not its current state.

## Definitions

### Values

- **Number**: an integer with a type, described under Numbers below.
- **Boolean**: `true` or `false`. A separate type: it never converts to a number, and a number never converts to a boolean.
- **Scalar**: a number or a boolean. Operators take scalars, and enum values only in `==` and `!=`.
- **Reference**: a value that aliases another binding, made by `&name` (shared) or `&mut name` (mutable, which requires a `let mut` target). `*name` reads the scalar that it points at. A reference is never a scalar, so it needs `*` to be used as one.
- **Array**: a fixed-length sequence of scalars, or of function values, that share one element type, written `[1, 2, 3]` or `[I32; 3]`. The length is part of the type. Read it as `a[i]`, replace an element with `a[i] = v;` under `let mut`. A `let` copies an array, and no operator takes a whole array.
- **Struct**: a named set of typed fields, described under Structs below.
- **Enum**: a named set of variants, such as `Color::Red`, described under Enums below.
- **Function value**: a function, typed `(Type, ...) => Type`, held by a name, field or array element. It is never a reference, a number or an export, as described under Function values below.
- **Value**: a scalar, an enum value, an array, a struct, a function value, or a reference. A binding holds a value.
- **Exit code**: an integer of any number type. A boolean result exits with 1 for `true` and 0 for `false`.

### Numbers

- **Number type**: `Int`, the default, or a fixed-width type named by a literal's suffix, as in `100U8`: `U8`, `U16`, `U32`, `U64`, `I8`, `I16`, `I32` or `I64`. `Int` holds the safe integers. The 64-bit types keep their full ranges, but a value beyond the safe integers is an error.
- **Widening**: two numbers of different types combine at the narrowest fixed-width type that holds both ranges. `Int` adopts the other operand's type. If no type holds both, the expression is a static error.
- **Assignment**: an assignment keeps the declared type of its name. An `Int` converts when its value fits; any other type must match exactly.
- **Annotation**: `let name : Type = value;` gives the name a number type, `Bool` (which accepts only booleans), an enum name, an array type `[Type; length]`, or a function type. A plain integer literal takes the type and must fit it, or it is a static error. Any other `Int` converts at run time, and overflow there is a run-time error. Another number type must have a range that the annotated type holds, or it is a static error. A reference cannot be annotated.
- **Overflow**: a result, or a conversion, outside its type's range is a run-time error. A literal outside its suffix's range is a static error.
- **Negation**: `-x` keeps the type of `x`, and it binds tighter than any binary operator.

### Statements

- **Group**: a parenthesized `( ... )` expression, or a braced `{ ... }` block used as an expression.
- **Statement**: a `let` declaration, an assignment `name = ...;` or `name op= ...;` to a `let mut` binding, an assignment `*name = ...;` through a `&mut` reference, an enum or struct declaration, a function declaration, a block statement, an if statement, or a while statement.
- **Block statement**: a braced `{ ... }` at statement position that holds only statements. It runs in its own scope and produces no value. Its closing brace comes right after a `;`, or after a nested block statement that ends the same way.
- **If statement**: `if (cond) { ... } else { ... }` at statement position whose two branches are both block statements. It runs one branch and produces no value. An `if` without `else`, or with an expression branch, is an expression instead.
- **While statement**: `while (cond) { ... }` at statement position. The condition must be a boolean, checked before each run of the block, which is a block statement. The loop runs until the condition is false or the run-wide iteration budget is spent. It produces no value and is never an expression.

### Scopes

- **Body**: zero or more statements followed by one final expression, which gives the body its value. A block expression is a body in braces. The program is a body without braces.
- **Scope**: the bindings declared by one body. A nested body sees enclosing names and may shadow them. An assignment updates the innermost binding of its name.
- **This read**: `this.name` reads a name in scope, as `name` does, from the nearest enclosing body that declares it. A module is imported, not declared by a body, so `this.lib` is an error. Bare `this` is a record of the values and functions the innermost block declares, with each value as a field and each function as a method. A nested block's record holds only its own names. `this` is a reserved word, so it cannot name a declaration.
- **AST**: the tree of expressions, statements and bodies that parsing produces. Validation computes types over it without changing it, and evaluation reads the AST, never tokens.

### Operators

- **Precedence chain**: from loosest to tightest, `||`, `&&`, one comparison, `+ -`, `* /`, then operands. Operands are literals, names, `!`, `*name`, groups, and the `if` and `match` expressions.
- **Comparison**: `== != < <= > >=`. Ordering requires numbers; equality requires two values of one kind: booleans, numbers, or one enum's variants. Numbers compare at their common type: `1U8 == 1I8` is true. Comparisons do not chain: `1 < 2 < 3` is an error.
- **Logic**: `&&`, `||` and prefix `!` require booleans. Both sides of `&&` and `||` are always evaluated, so either side's error is reported.
- **Arithmetic**: `+ - * /` require numbers with a common type, and the result has it. Division truncates toward zero. A literal `0` divisor is rejected before evaluation; any other zero divisor is a run-time error.
- **Compound assignment**: `name op= value;` on a `let mut` number means `name = name op value;`, where `op` is `+`, `-`, `*` or `/`, so both must be numbers.
- **Type test**: `value is Name` is a boolean at the comparison level, and it does not chain. The operand is a number, boolean or bare `this` record. Name is a number type, Bool, a function or a struct. A number fits Name's range. A record matches the function that returned it, or a struct whose field names and types match, with each enum or struct field naming the same declaration. Any other pairing is false.

### Matches

- **Match**: `match (value) { case pattern => body; ... }`, an expression whose value is the body of the first case whose pattern equals the value, or of the `_` case. The value is a scalar, and only the chosen body is evaluated. A match is never a statement, so `match (...) { ... };` at statement position is an error.
- **Pattern**: a literal that has a common type with the value, a variant such as `Color::Red` of the matched enum, or `_`, which matches any value.
- **Coverage**: a match is valid only when it has a `_` case, when a boolean value has both a `true` case and a `false` case, or when an enum value has a case for every variant. Every case body must produce the same type.

### Structs

- **Declaration**: `struct Name { [mut] field : Type, ... }` is a statement in any block, and its name is bound in that block only. A field's type is a number type, `Bool`, an enum, an array type, or a struct declared earlier in an enclosing or the same block. Field names are distinct, and a struct never contains itself, so its size is finite.
- **Literal**: `Name { field : value, ... }` gives every field exactly once, in any order. Each value takes its field's declared type, as an annotation does.
- **Read**: `a.b.c` reads a field. A field that holds a scalar is an operand like any name. A field that holds a function is read as a function value, not an operand. A struct is never a single value, so it cannot be an operand, a condition, a match scrutinee, or an element.
- **Copy**: a `let` that names a struct, or a field holding one, copies it, including every part of it.
- **Assignment**: `place = value;` stores into a name, field or element chain. The root must be `let mut`, and every field on the path must be declared `mut`.

### Enums

- **Declaration**: `enum Name { V1, V2, ... }` is a statement in any block, and its name is bound in that block only, as a struct's is. Variant names are distinct, and an enum has at least one.
- **Variant**: `Name::Variant` is a value. It is valid only when `Name` is an enum visible in the block and `Variant` is one of its variants. A bare enum name is a type, not a value.
- **Identity**: two enum types are the same only when they come from one declaration. An enum declared in an inner block is a different type from an outer enum of the same name.
- **Use**: an enum value may be held by a let, a parameter, a return, a struct field, or a `let mut` binding that is assigned a whole variant, including through a `&mut` reference. It is never an array element, a number operand, or the final value of a program.
- **Comparison**: `==` and `!=` compare two variants of one enum. Ordering is an error.

### Functions

- **Function**: `fn name(params) : Type => expression;` is a statement that binds the name to the function in its block. Its body is one expression that may name its parameters and any name visible where the function is declared.
- **Function expression**: `(params) : Type => expression` yields a function value, with no semicolon. Its `: Type` may be omitted and is then inferred from the body. It has no name, so it cannot call itself; a recursive function uses the statement form.
- **Parameter**: `name : Type` receives a copy. `name : &Type` shares the caller's binding, and `name : &mut Type` lets the body write through `*name`.
- **Result**: a function returns a value of its declared type, or a reference when the type is `&Type` or `&mut Type`. The `: Type` may be left out for a value, in which case the type is that of the body, which is checked before the function is bound. A reference result must be declared.
- **Call**: `name(arg, ...)` gives one argument per parameter, in order. `this.name(arg, ...)` is the same call, made on a name in scope. `call(...).name(arg, ...)` calls a function of the record that the call returns, and reading `.name` without a call is an error. `name(a)(b)` calls the function value that the first call returns, and each call keeps its own arguments. Recursion is allowed, except for a function with an inferred result, whose type is not yet known inside its own body.

### Function values

- **Type**: `(Type, ...) => Type` gives a function's parameter types and result type. It may annotate a let, a parameter, a result, a struct field, or an array element type such as `[(I32, I32) => I32; 2]`. Its parameters and result are never references, and a reference cannot have a function type.
- **Value**: a bare function name, a function expression, or a name, field or element that holds one, is a function value of that type. A let may omit its annotation and take the type of the function it holds, as `let func = add;` does.
- **Call**: a call of a name that holds a function checks its arguments against the function type, as a call of a declared function does. Calling a function held in a field or element directly is future work, listed below.
- **Fit**: a named function with an inferred plain-integer result, such as `fn g() => 5;`, fits a declared scalar result only when the literal fits it, so `() => U8` rejects `fn g() => 300;`.
- **Assignment**: a `let mut` name, field or element of function type may be assigned another function of the same type.
- **Sameness**: two function types are the same when their parameter and result types are the same. An array of functions has one function type.
- **Restrictions**: a function value is never a number or boolean, and it is not exported with `out`. A record with a function field never matches a struct in an `is` test.

### Modules

- **Module**: a named Tuff source, held by the caller in a map from key to source. A module's key is its path, its names joined with `/`. A name contains no `/`, so each path has exactly one key.
- **Entry**: a list of one or more names. The first names a top-level module, and each further name names a module nested in the one before. Interpretation starts at that module, and runs only the modules that it reads.
- **Empty entry**: an empty list names no module, and so does a path whose key the map does not hold. A read of such a key is also a `module` error, and it spells the path as `lib::bar`, never as the key `lib/bar`.
- **Export**: `out let name = value;` at the top level of a module makes a number, boolean or enum value readable from other modules. `out` must come directly before `let`, so a nested declaration cannot be exported.
- **Module read**: `name.field` reads the export `field` of the module keyed `name`, and `outer::inner.field` reads the export of the nested module keyed `outer/inner`. A module runs once, after the modules it reads. Only a read resolving to a module in scope loads it, so a same-named struct or let shadows it. A module with no final expression has the value 0. An export is read-only, and an array, struct, reference or function value cannot be exported.

### Type aliases

- **Alias**: `type Name = Type;` gives a declared type a second name, and the target may be any declared type, including an array type. The alias is the same type as its target, so `x is Name` behaves like `x is Target`.
- **Scope**: an alias is visible in the block that declares it and the blocks inside it. It shares that block's namespace with lets, structs, enums and functions, so a second declaration of the name there is an error. A declaration of the same name in an inner block, such as a struct, let, enum or function, hides the alias inside that block, so the alias is never applied to a name the inner block binds.

## Invariants

### Pipeline

- Source is tokenized, parsed into a syntax-only AST, validated, and only then evaluated. Validation and evaluation never see tokens.
- A module's reads are collected from its AST after parsing and before validation. No loader scans tokens to find them.
- Type aliases are resolved in place right after parsing, before validation, so the later passes see only declared type names.
- The division check and every other pass that visits all expressions go through the one walk in `evaluator/ast/walk.ts`. The semantic checker keeps its own switch over node kinds, so a new kind is added to both.
- Validation runs two passes before evaluation: the semantic checks in source order, then the literal division check. The literal division check rejects a division by the literal `0` on every path, including an untaken `if` branch, an untaken `match` case, a `while` body that never runs, and an unreached block.
- Any other division by zero is lazy: it fails only when evaluation reaches it, so an untaken branch never fails for it.
- Name and reference checks during evaluation are defensive fallbacks. Reaching one returns an `internal` error, which means validation has a gap, not that the user wrote bad source.

### Typing

- Validation computes each expression's type in source order. The parser never assigns a type.
- A binding's type is the type of its declaration, and it never changes. An assignment, or `*name = ...;`, must supply a value of that type, or an `Int` that converts to it.
- Each number's type is decided by validation from its literals, operators and annotations. Evaluation computes values in the type it is given and never chooses one.
- The parser accepts any identifier after a colon as a type name. Validation resolves it to a number type, `Bool`, or a struct declared in an enclosing block, and reports an unknown name as an invalid-source error before evaluation.
- Arithmetic and ordering take numbers. `&&`, `||` and `!` take booleans. Equality takes two values of the same kind.
- A reference is never a scalar. `*` reads exactly one level, so a reference to a reference cannot be read as a scalar.
- An array's element type is one type for every element, and its length is part of its type. Its elements are all scalars or all function values of one function type. A `let` naming an array copies it.
- A match's patterns must have a common type with the scrutinee, and a pattern after `_`, or a repeated literal, is an error.

### References and bodies

- A name is bound once per body and must be declared before use. Only a `let mut` binding can be assigned with `name = ...;` or `name op= ...;`, and a name holding a reference is never replaced by a scalar that way.
- A body is zero or more statements followed by a final expression. A body without one is an error.
- A block statement has no final expression, so an expression inside it is an error. A brace at statement position that does not end with `;` is a block expression instead.
- A block statement opens its own scope, which is popped when the block ends. Its declarations are not visible after it.
- A `while` at statement position is always a statement, so its braces never produce a value.
- The statement-or-expression decision for a block looks only at the tokens before its matching closing brace. For an if, it looks only at the if's own branches, never at tokens after the last branch.
- An if statement needs both branches to be block statements. A mix of a block statement and an expression is an error, never an expression.
- A reference names a declared binding in the same or an enclosing body, so it never outlives its target. `&` and `&mut` take a declared name only.
- `*name = ...;` is valid only when `name` holds a `&mut` reference to a binding that holds a scalar.

### Struct rules

- A struct or enum name and a let name share one namespace per block, so a second declaration of any of them is an error.
- A struct name is a type only. Using it as a value is a static error, and a struct declared later in a block is not visible earlier in it.
- A struct value always matches its declaration. A missing or extra field at run time is an internal error, because validation rules it out.
- A copy made by `let` or by a literal is independent of its source, so changing one never changes the other.

### Function rules

- A function body sees the parameters and the blocks enclosing its declaration. Those blocks are shared, not copied, so the body reads their current values.
- An argument for a reference parameter must name a binding with `&` or `&mut` whose type matches the parameter. A value argument must not use `&`.
- A call is checked against its signature before evaluation, including argument count, types and mutability.
- A call is charged to the run's budget like a loop-body run, so exponential recursion stops with `Err` and cannot hang.
- A function with an inferred result is not in scope inside its own body, even when an enclosing block declares a function of the same name, so a call there is a static error.
- A function expression binds no name. Its body sees the blocks where the expression appears, as a declaration does.
- Hidden bindings hold a method call's record. The AST marks them hidden, so no identifier can name them.

### Failure

- The interpreter never throws. Every failure is a returned `Err`.
- One work budget is shared by every loop-body run and function call, so nesting cannot multiply it. Exhausting it returns `Err`, so no program runs forever.
- Calls nest up to a fixed depth, and a deeper call returns `Err` rather than overflowing the stack.
- Every structured error has four fields: `message` (what failed), `context` (the token, name or operands at the position), `why` (why it occurred), and `fix` (how the source can be corrected).
- An exit code is never `NaN`, infinite or unsafe. A result or conversion outside its type's range returns `Err` with kind `overflow`, never a rounded value.
- Each group opener closes only with its matching closer. A mismatched closer is an error.
- An index outside an array at run time returns `Err` with kind `out-of-bounds`. A literal index outside it is a static error.
- Errors about the caller's module map, such as an empty entry list, a path with no source, or modules that read one another in a cycle, have kind `module`, carry no source position, and are never `invalid-source` errors. A read of a missing module, such as `lib::bar.x`, is one of these. An error inside a module names that module in its context, as well as the position.
- Errors about a call of a call's result describe the function being called, never a hidden name.

### Boundaries

- The core has no dependency on Bun, the filesystem, or the process environment.
- Validation bindings hold the data their checks need, such as a literal's integer value, never the syntax nodes that produced it.
- The number model lives in `evaluator/ast/numeric.ts`, which the parser, validator and evaluator all import.
- Each layer imports only from the layers listed under Structure. No file imports from a layer that depends on it.

## Structure

The layers form one acyclic dependency direction, bottom up:

- `core/`: `Result` and the structured error union. Imports nothing from the project.
- `lexer/`: turns source text into tokens, with the token types in `tokens/`, and `tokens.ts` holding the `Token` union. Imports `core/`.
- `evaluator/ast/`: node types, declared types in `annotation.ts`, the number model in `numeric.ts`, and `walk.ts`, the one traversal. Imports `lexer/` types and `core/`.
- `evaluator/parse/`: turns tokens into an AST, checking syntax and choosing node kinds. Shared helpers live in `base/`. Imports `lexer/`, `evaluator/ast/` and `core/`.
- `evaluator/validate/`: computes types and checks names, mutability, references, aggregates, match coverage and literal division. Shared helpers live in `base/`, types in `types/`, aggregates in `collection/`, and functions in `function/`. Imports `evaluator/ast/` and `core/`, never parse or eval.
- `evaluator/eval/`: turns a validated AST into a value. The root holds the store, control flow and calls; `type/` holds type tests and record shape matching; `operations.ts` holds the operator and conditional expressions; `runtime/` holds the environment and operators; `collection/` holds arrays, structs, places and copies. Imports `evaluator/ast/` and `core/`, never parse or validate.
- `modules/`: loads an entry and the modules it reads, once each, in dependency order, rejecting cycles. Imports `evaluator/`, `lexer/` and `core/`.
- `interpreter.ts`: composes the phases and exposes `interpretTuff` and `interpretTuffModules`.

Each parser's lookahead lives in `evaluator/parse/lookahead/`, which imports only `lexer/`, `parse/base/cursor` and its own folder. Recursion passes functions in: parsers take the expression parser, validators take the checker and the value fit, and evaluators take `Steps` and `Evaluators`.

### Enums

Declarations parse in `parse/collection/enum.ts`. Validation sits in `validate/collection/enum.ts`, with its errors in `validate/base/enum-errors.ts`, and enum types live in `validate/types/type-model.ts`. Evaluation sits in `eval/enum.ts`, which gives variant values and the exit code of a program.

### Modules

Module runs sit in `eval/module.ts`, which gives the exports their values. Module validation sits in `validate/program.ts`, with its errors in `validate/base/module-errors.ts`. The loader that runs modules in dependency order, reading their imports from the AST, is in `modules/load.ts`.

### Type aliases

Declarations parse in `parse/collection/alias.ts`. The resolution pass sits in `evaluator/alias/resolve.ts`, with its errors in `evaluator/alias/errors.ts`, and runs on each program and module after parsing. It replaces each annotation, struct literal name, variant's enum name and `is` target that names an alias, so validation and evaluation never see an alias name.

### Syntax tree

`evaluator/ast/ast.ts` holds the `Expr`, `Statement` and `Body` unions. Node shapes live in `nodes.ts` and `statement-nodes.ts`, generic over their child types, so `Expr` and `Statement` refer to each other without an import cycle.

### Functions

Declarations parse in `parse/operands/function.ts` and calls in `parse/collection/call.ts`. Validation sits in `validate/function/declaration.ts`, with its errors in `validate/base/function-errors.ts`. Evaluation sits in `eval/function.ts`, which receives evaluators through `Evaluators`. Method calls parse in `parse/collection/access.ts`. A chain such as `f(1)(2)` parses in `invokedCall` in `parse/collection/call.ts` into a call whose `callee` is the call before it, and validation and evaluation take the callee's function value. Assignment targets in `parse/collection/assign-place.ts`. Function values are validated in `validate/collection/function-value.ts`, and arrays of them in `validate/collection/array-fit.ts`. At run time a function value is a `FunctionValue` in `eval/runtime/env.ts`, which an array element may also hold. Function expressions parse through `parse/operands/operand.ts` into `parse/operands/function.ts`, validate in `validate/collection/value.ts`, and evaluate in `eval/function.ts`. Validation of a declaration takes the value fit as a parameter, so `validate/function/declaration.ts` never imports `collection/`.

### Limits

Files stay under 300 lines, functions under 50, and folders hold at most 10 files and 10 subdirectories. ESLint enforces the line and function limits. The structure check enforces the folder limits and rejects import cycles between files and between folders. Shared helpers live in a `base/` folder that imports nothing from its siblings, so the folder graph stays acyclic.

### Tests

Tests sit beside the code they exercise, in the folder of the feature they cover, such as `evaluator/loop.test.ts`. `tests/` holds the end-to-end tests in `interpreter.test.ts` and `divisor.test.ts`, the module entry point in `modules.test.ts`, and the layer and cycle checks in `architecture.test.ts`. When a test file nears 300 lines, its new tests go into a sibling file rather than growing it. The layer check covers source files only.

## Potential Problems

- Values are exact only within 2^53, since the evaluator uses JavaScript numbers. Until BigInt backs `U64` and `I64`, their results are rejected or inexact.
- New layers and import rules must be added to `tests/architecture.test.ts`, or they go unchecked.
- Parsing recurses, capped at 1,000 levels, and calls nest up to 200; deeper input returns an `Err`.
- Aliasing is unchecked: several `&mut` references to one binding may coexist.
- Both operands of `&&` and `||` are always evaluated, which is safe only while expressions have no side effects.
- A block's statement role depends on tokens before its closing brace, so a stray `;` silently changes meaning.
- Static errors win over run-time errors, even when a run-time error comes earlier in the source.
- The semantic checker and the division check each visit every node kind, so a new kind must be handled in both or its divisions go unchecked. Keep constant folding out of the parser.
- A struct literal is recognized only when a field name follows the brace, so an empty struct cannot be built, and the error reported for `Name {}` is misleading.
- An error's position inside an imported module refers to that module's source, and the module is named in the context only. A `::` path followed by a dot is always read as a module, since no local declaration can hide it. A variant such as `Color::Red` followed by a dot is reported as a missing module, `Color::Red`.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile. Module names are map keys only: a name is never resolved as a file path, and lookups read own properties, so a name such as `__proto__` is simply unknown.
- **Resource exhaustion**: one run-wide work budget bounds all loop runs and function calls, and recursion depth is capped by the call-depth and parser nesting limits. Array literals are bounded by source length; any future repeat form, such as `[0; n]`, must cap `n` before allocating. Struct nesting is finite because a struct may not contain itself. Missing: a bound on memory, since declarations are limited only by source length.
- **Data exposure**: error messages must not echo unbounded source, environment values, or hidden names. Missing: names are not length-limited, echoed names are not truncated, and an error about a method call on a call's record still shows a hidden name such as `f()`.
- **State changes**: the interpreter must not perform I/O. Any future effect, such as a file write or network call, must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace recursive expression parsing with precedence climbing, and give grouping one token kind that records its opener and closer, so the nesting cap and each grouping rule are written once.
- Accept `else if` chains as nested if statements at statement position, so their classification and errors match the source.
- Share one body parser and one evaluator helper for bodies, and one child list per node kind for the walk and the semantic checker.
- Decide whether aliasing needs rules, such as one `&mut` per binding at a time, and add them if so.
- Add `place op= value;` for fields and elements, plus `*name op= value;` through a `&mut` reference, each with the number-only check that `name op=` uses.
- Accept an empty struct literal, `Name {}`, for a struct with no fields.
- Add a `cli/` layer that owns process arguments, stdin, stdout and exit codes. The library keeps no process access.
- Move the shared `sharedEnum` helper from `validate/types/operator.ts` into `validate/base/`, where `match.ts` and the operator checks can both import it.
- Export structs, enums, arrays and functions from a module.
- Carry a module path in the AST as a list of segments, not as one name joined with `/`, so messages print `lib::bar` and the validator never sees a synthetic name.

### Functions

- Let a call returning an array or struct be assigned with `=`, used in a struct literal field, and read by field.
- Let a body return a reference to a parameter's field or element, and read fields through a reference parameter.
- Let a reference result be used wherever a reference is accepted.
- Make arithmetic exact for every type: BigInt for `U64` and `I64`, integer division that computes the remainder first.
- Add `break` and `continue`, and decide whether `while` can also be an expression.
- Call a function held in a struct field or array element directly, as `h.f(3, 4)` and `arr[1](3, 4)`, with the check that a held call makes, and accept function values as the result of an `if`, `match` or block.
- Make scalars, arrays, structs and references one tagged union with a `kind` field, and keep struct declarations apart from values in the environment. Keep one range-error and one index-error builder for `core/` and validation.

## Performance

- Parsing: a recursive-descent parser can overflow the stack on deeply nested input. Keep the depth limit until the parser is iterative.
- Arrays: element reads and writes take constant time, but a `let` that copies an array costs its length. Measure copies before adding sharing.
- Structs: a `let` or a literal copies every part of a struct, so a deeply nested struct costs its full size at each copy. Measure before adding sharing.
- Calls: each call copies its arguments into a new scope, so a call-heavy program costs time and memory per call. Measure a recursive workload before optimizing calls.
- Evaluation: one run-wide budget of 1,000,000 loop-body runs and calls stops every while and every recursion. The scope allocated for each iteration should be profiled before it is optimized.
- Validation: two linear passes over the AST before evaluation, the semantic checks and the division check. Keep each pass linear, and merge them only if a profiler shows the second pass costs time.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
