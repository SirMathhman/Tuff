# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number | bigint, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop` and `while`, which draw on one step budget for the whole program. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Integer**: digits with an optional, range-checked suffix (`U8` to `I64`). Values beyond 2^53-1 are BigInts, which never mix with plain integers.
- **Type**: a suffixed literal, a `Bool`, a comparison or a typed binding gives a type. An untyped integer takes the type it meets; types never mix.
- **Binding**: a name, a `mutable` flag and a value. An annotation (`let x : U8 = ...`) is checked on every store. Unannotated integers default to I32. Only `let mut` is assignable.
- **Array**: `[a, b]` has a static size and one element kind, and may nest; `a[i]` reads or writes a checked element.
- **Reference**: names a variable and reads its latest value. `&x` has type `*T` and `&mut x` has type `*mut T`; `*mut` permits `*y = expr;`. Only integers are targets.
- **Operators**: `!`, `&&` and `||` take booleans and short-circuit. Comparisons take integers, `==` and `!=` take one kind, and nothing chains. `true` and `false` yield 1 and 0 as results.
- **Branches**: `if` needs a boolean condition, a required `else` and one kind for both branches. `match` takes the first case whose pattern equals its subject; cases share one kind and cover every value.
- **Loops**: `loop { body }` ends with `break value;`, and all breaks share a kind. `while (c) statement` yields no value.
- **Block statement**: `{ statements }` at statement start has no value; elsewhere `{` is a block expression.
- **Invariant**: every failure is a `Result` error with a category code, what, where, why and how; nothing throws.

## Structure

Modules sit in `src/` by stage: `shared/`, `tokenize/`, `parse/`, `check/` and `evaluate/`. Dependencies flow only downward:

- `result.ts`, `errors.ts`: the Result type and helpers, and the ProjectError type. Depend on nothing.
- `types.ts`: type names, static types and Operand. Depends on nothing.
- `tokenize.ts`: source text to tokens (integers, identifiers, keywords and symbols). Depends on the error and result modules.
- `scope.ts`: Scope, Binding, Reference and name resolution. Depends on nothing.
- `operations.ts`: pure checks and updates on integers, booleans and arrays, with no parser state. Depends on the error, result and scope modules.
- `ast.ts`: the syntax tree types. Depends on types and errors.
- `typeState.ts`, `typeStatements.ts`, `typecheck.ts`: checker state, statement rules, and expression rules with the program check. It returns a TypeMap for run-time range checks. Depends on ast, operations, errors and result.
- `parseState.ts`, `parseStatements.ts`, `parseExpressions.ts`, `parse.ts`: parser state, statement rules, expression rules, and the program entry. Syntax errors and checks that need no values. Depends on tokenize, operations, ast, errors and result.
- `evalState.ts`, `evalStatements.ts`, `evaluate.ts`: evaluator state, statement rules, and expression rules with the program entry. Makes every value check. Depends on ast, operations, scope, errors and result.
- `index.ts`: the public `interpretTuff` entry point. It runs tokenize, parseProgram, checkProgram and evaluateProgram in that order, stopping at the first error.

Each rule module reaches expression rules through entry points in its state, so no module imports one that imports it back. Parsing runs no value, so loops run their body from the same tree.

## Potential Problems

- **Reference lifetime**: references are safe only while they target a visible name; any feature storing a reference past scope exit must re-check this.
- **Arrays are not values**: they cannot be copied, passed or returned, so they are never aliased. A skipped out-of-bounds index is still reported.
- **Checked order**: syntax errors come first, then type errors, then value errors. A type error in a branch that never runs is still reported. The checker must mirror the evaluator's scopes, or names get the wrong types.
- **Shared step budget**: all loops and whiles share 100,000 passes, so nesting cannot multiply the work beyond that total.
- **Statement-only breaks**: a `break` is a statement, so it cannot be an operand; it sits in a block, loop, while body, if branch or block expression.
- **Short-circuit in evaluation**: skipping is a run-time flag in `evaluate.ts`, so skipped operands and branches perform no writes or breaks but are still checked.
- **Checked skipped code**: a skipped branch is still value-checked, so `if (true) 1 else 1 / 0` fails with division by zero.
- **Aliasing**: many `&mut` references may name one variable; no exclusivity rule rejects them. Writes are sequential, so this is safe today; a borrow rule is needed before concurrency.
- **Syntactic statement lookahead**: a token scan decides whether `if` or `{` starts a statement, so it must agree with the parser. Bracket pairs are computed once per parse. A dangling `else` binds to the nearest `if`.

## Security Concerns

Source text is untrusted input from any caller, including text a model generated. Today the only risk is resource use, since there is no I/O and no user-defined function. Loops and whiles are the first source of unbounded work. A prompt-injected program can at most waste steps or return a wrong number.

Controls in place:

- A nesting depth limit of 256 factors, blocks, array literals and if-statement chains, reported as a ProjectError.
- Checked integer arithmetic: a plain result outside the safe integer range, or a BigInt result outside the 64-bit range, is a ProjectError.
- Array indexes checked against the static length, reported as a ProjectError.
- A step budget of 100,000 passes shared by every loop and while in the program, nested or sequential, reported as a ProjectError.
- A cap of 100,000 characters on source length, reported as a ProjectError before tokenizing.

Controls still required:

- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.
- A step budget that counts element copies as well as passes, so one long-running write cannot cost far more than the budget allows.

## Future Work

- Decide statement or expression from the parse itself, so no token lookahead is needed.
- Allow expression statements.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether references may point at booleans, which are rejected only when read through '*', or at other references, which are rejected when taken.
- Give every expression and annotation a static type, including array types (`[U8; 2]`) and branch types.
- Move the value types in scope.ts and the type names in operations.ts into a values module that depends on nothing, make ast.ts depend on it rather than operations, and move the array updates into an arrays module.
- Split index.test.ts by feature, so the test file stays small.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-runs its body from the tree, so a loop costs passes times body length, and nested loops multiply.
- Each element write copies its array, and each whole-array assignment checks shape, so one write costs time proportional to the array's length. The step budget counts element copies as well as passes, so a write costs as much budget as the arrays it copies.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference goes straight to its target scope, so it costs one map lookup. Finding the reference's own name still walks the scope chain.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
