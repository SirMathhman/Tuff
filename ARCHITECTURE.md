# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number | bigint, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop` and `while`, which draw on one step budget for the whole program. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Integer**: digits, optionally followed with no space by `U8`, `U16`, `U32`, `U64`, `I8`, `I16`, `I32` or `I64`. A suffix range-checks the literal, including a leading minus. Values beyond 2^53-1 are BigInts, which never mix with plain integers.
- **Binding**: a name, a `mutable` flag and a fixed kind (integer, boolean, reference or array); only `let mut` is assignable. `let x : U8 = ...` fixes a type that every stored value must fit. `true` and `false` are 1 and 0 as results.
- **Array**: `[a, b]` has a static size and one element kind, and may nest; `a[i]` reads or writes a checked element.
- **Reference**: names a variable and reads its latest value; `&mut` permits `*y = expr;`, `&` reads only; only integers are targets.
- **Operators**: `!`, `&&` and `||` take booleans and short-circuit. Comparisons take integers, `==` and `!=` take one kind, and nothing chains.
- **If**: an expression needs a boolean condition, a required `else` and one kind for both branches; a statement's `else` is optional.
- **Match**: `match (v) { case p => expr; ... }` takes the first case whose pattern equals `v`. Patterns are integers, booleans or `_`; cases share one kind and must cover every value.
- **Loops**: `loop { body }` ends with `break value;`, and all breaks share a kind. `while (c) statement` yields no value. A break outside a loop is an error.
- **Block statement**: `{ statements }` at statement start, with no value; other `{` is a block expression.
- **Invariant**: every failure is a `Result` error with a category code, what, where, why and how; nothing throws.

## Structure

Modules, with dependencies flowing only downward:

- `result.ts`: the Result type and helpers. Depends on nothing.
- `errors.ts`: the ProjectError type. Depends on nothing.
- `tokenize.ts`: source text to tokens (integers, identifiers, keywords and symbols). Depends on the error and result modules.
- `scope.ts`: Scope, Binding, Reference and name resolution. Depends on nothing.
- `operations.ts`: pure checks and updates on integers, booleans and arrays, with no parser state. Depends on the error, result and scope modules.
- `ast.ts`: the syntax tree types. Depends on the error and operations modules.
- `typecheck.ts`: static type checks between parse and evaluation, recording nodes that need a run-time range check. Depends on ast, operations, errors and result.
- `parseState.ts`, `parseStatements.ts`, `parseExpressions.ts`, `parse.ts`: parser state, statement rules, expression rules, and the program entry. Syntax errors and checks that need no values. Depends on tokenize, operations, ast, errors and result.
- `evalState.ts`, `evalStatements.ts`, `evaluate.ts`: evaluator state, statement rules, and expression rules with the program entry. Makes every value check. Depends on ast, operations, scope, errors and result.
- `index.ts`: the public `interpretTuff` entry point that composes the stages.

Each rule module calls the expression rules through entry points held in its state, so no module imports one that imports it back. Parsing never runs a value, so a loop or while runs its body from the same tree on each pass, and the body is parsed once.

## Potential Problems

- **Reference lifetime**: references are safe only while they target a visible name; any feature storing a reference past scope exit must re-check this.
- **Arrays are not values**: they cannot be copied, passed or returned, so they are never aliased. A skipped out-of-bounds index is still reported.
- **Deferred value checks**: a syntax error anywhere is reported before any value error. A program that ends without its final expression reports that error after its statements run.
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

Controls still required:

- A cap on source length. None exists, so a very long source costs tokenizer and parser time before any limit applies.
- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.

## Future Work

- Decide statement or expression from the parse itself, so no token lookahead is needed.
- Allow expression statements.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether references may point at booleans or at other references, both of which are rejected today.
- Finish typed values: reference types (`*U8`), array types (`[U8; 2]`) and branch types. Annotations accept only the integer and Bool names so far.
- Move the value types in scope.ts into a values module, and the array updates in operations.ts into an arrays module.
- Make ast.ts depend on the values module rather than on operations.
- Cap source length and report an excess as a ProjectError.
- Move the modules into a src/ directory and split index.test.ts by feature, so no directory or test file grows large.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-runs its body from the tree, so a loop costs passes times body length, and nested loops multiply.
- Each element write copies its array, and each whole-array assignment checks shape, so one write costs time proportional to the array's length. The step budget counts passes, not this work, so a loop of writes over a large array is the first array risk.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference walks the scope chain. This is cheap at current depths but grows with nesting.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
