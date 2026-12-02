# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number | bigint, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop` and `while`, which draw on one step budget for the whole program, and array element copies draw on it too. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Integer**: digits with an optional, range-checked suffix (`U8` to `I64`). Values beyond 2^53-1 are BigInts, which never mix with plain integers.
- **Type**: a suffixed literal, a `Bool`, a comparison or a typed binding gives a type. An untyped integer takes the type it meets; types never mix.
- **Binding**: a name, a `mutable` flag and a value. An annotation is checked on every store; unannotated integers default to I32. Only `let mut` assigns.
- **Array**: `[a, b]` has type `[T; n]`, with the length in the type; all elements share one type `T`, which an annotation may write (unannotated arrays take I32). `a[i]` reads or writes a checked element.
- **Reference**: names a variable and reads its latest value: `&x` has type `*T`, `&mut x` has type `*mut T`, and only `*mut` permits `*y = expr;`. A Bool target may be taken and read through '*'.
- **Operators**: `!`, `&&` and `||` take booleans and short-circuit. Comparisons take integers, `==` and `!=` take one kind, and nothing chains. `true` and `false` yield 1 and 0.
- **Branches**: `if` needs a boolean condition, a required `else` and one kind for both branches. `match` takes the first case whose pattern equals its subject; cases share one kind and cover every value.
- **Loops**: `loop { body }` ends with `break value;`, and all breaks share a kind. `while (c) statement` yields no value.
- **Block statement**: `{ statements }` at statement start has no value; elsewhere `{` is a block expression.
- **Invariant**: every failure is a `Result` error with a category code, what, where, why and how; nothing throws.

## Structure

Modules sit in `src/` by stage: `shared/`, `tokenize/`, `parse/`, `check/` and `evaluate/`. Dependencies flow only downward, and lint enforces it:

- `result.ts`, `errors.ts`: the Result type and helpers, and the ProjectError type. Depend on nothing.
- `types.ts`: type names, static types and Operand. Depends on nothing.
- `tokenize.ts`: source text to tokens (integers, identifiers, keywords and symbols). Depends on the error and result modules.
- `scope.ts`: Scope, Binding, Reference and name resolution. Depends on nothing.
- `operations.ts`: pure checks and updates on integers, booleans and arrays, with no parser state. Depends on the error, result, scope and types modules.
- `ast.ts`: the syntax tree types. Depends on types and errors.
- `typeState.ts`, `typeStatements.ts`, `typecheck.ts`: checker state, statement rules, and expression rules with the program check. It returns a TypeMap for run-time range checks. Depends on ast, operations, types, errors and result.
- `parseState.ts`, `parseStatements.ts`, `parseExpressions.ts`, `parse.ts`: parser state, statement rules, expression rules, and the program entry. Syntax errors and checks that need no values. Depends on tokenize, operations, ast, types, errors and result.
- `evalState.ts`, `evalStatements.ts`, `evaluate.ts`: evaluator state, statement rules, and expression rules with the program entry. Makes every value check. Depends on ast, operations, scope, types, errors and result.
- `index.ts`: the public `interpretTuff` entry point. It runs tokenize, parseProgram, checkProgram and evaluateProgram in that order, stopping at the first error.

Each rule module reaches expression rules through entry points in its state, so no module imports one that imports it back. Parsing runs no value, so loops run their body from the same tree.

## Potential Problems

- **Reference lifetime**: references are safe only while they target a visible name; any feature storing a reference past scope exit must re-check this.
- **Arrays are not values**: they cannot be copied, passed or returned, so they are never aliased. A skipped out-of-bounds index is still reported.
- **Checked order**: syntax, then type, then value errors. A type error in an untaken branch is still reported. The checker must mirror the evaluator's scopes.
- **Shared step budget**: loops, whiles and array element copies share 100,000 steps, so nesting cannot multiply the work beyond that total.
- **Mixed kinds**: mixing kinds in one array, if or loop is a static error; a value of unknown kind waits for run time.
- **Statement-only breaks**: a `break` is a statement, so it cannot be an operand; it sits in a block, loop, while body, if branch or block expression.
- **Short-circuit in evaluation**: skipping is a run-time flag in `evaluate.ts`, so skipped operands and branches perform no writes or breaks but are still value-checked: `if (true) 1 else 1 / 0` fails.
- **Aliasing**: many `&mut` references may name one variable, with no exclusivity rule. Writes are sequential, so this is safe today; a borrow rule is needed before concurrency.
- **Syntactic statement lookahead**: a token scan decides whether `if` or `{` starts a statement, so it must agree with the parser. Bracket pairs are computed once per parse. A dangling `else` binds to the nearest `if`.

## Security Concerns

Source text is untrusted input from any caller, including text a model generated. The main risk is resource use, since there is no I/O and no user-defined function yet. Loops and whiles are the current source of unbounded work; recursion will be the next. A prompt-injected program can at most waste steps or return a wrong number.

Controls in place:

- A nesting depth limit of 256 factors, blocks, array literals and if-statement chains, reported as a ProjectError.
- Checked integer arithmetic: a plain result outside the safe integer range, or a BigInt result outside the 64-bit range, is a ProjectError.
- Array indexes checked against the static length, reported as a ProjectError.
- A step budget of 100,000 steps shared by every loop, while and array element copy in the program, reported as a ProjectError.
- A cap of 100,000 characters on source length, reported as a ProjectError before tokenizing.

Controls still required:

- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.
- A call-depth limit of 256 and a step charged per call, once functions exist.

## Future Work

- Decide statement or expression from the parse itself, so no token lookahead is needed.
- Allow expression statements.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether a Bool reference should be rejected when taken, rather than when read through '*', and whether references may point at other references.
- Move the value types in scope.ts into a values module that depends on nothing, and move the array updates into an arrays module.
- Add functions: declarations and calls, a call-depth limit of 256, outer-variable capture rules, and reference returns checked for lifetime.
- Enforce the layering and the no-cycle rule with lint, so these dependency directions are checked automatically.
- Split index.test.ts by feature, so the test file stays small.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-runs its body from the tree, so a loop costs passes times body length, and nested loops multiply.
- Each element write copies its array, and each whole-array assignment checks shape, so one write costs time proportional to the array's length. The step budget counts element copies as well as passes, so a write costs as much budget as the arrays it copies.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference goes straight to its target scope, so it costs one map lookup. Finding the reference's own name still walks the scope chain.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
