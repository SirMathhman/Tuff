# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop` and `while`, which draw on one step budget for the whole program. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Integer**: digits, optionally followed by `U8` with no space. The suffix limits the value to 0..255 and adds no kind; `case` patterns reject it.
- **Binding**: a name with a value, a `mutable` flag and a fixed kind (integer, boolean, reference or array); only `let mut` bindings are assignable. `true` and `false` are 1 and 0 as results.
- **Array**: `[a, b]` has a static size, one element kind and may nest; only literals create one; `a[i]` reads or writes a checked element.
- **Reference**: names a variable and reads its latest value; `&mut` permits `*y = expr;`, `&` reads only; only integers are targets.
- **Operators**: `!`, `&&`, `||` take booleans; `&&` and `||` short-circuit. `<`, `<=`, `>`, `>=` take integers, `==`, `!=` take one kind, and no chaining.
- **If**: an expression needs a boolean `c`, a required `else` and one kind for both branches; a statement has an optional `else`.
- **Match**: `match (v) { case p => expr; ... }` takes the first case whose pattern (integer, `true`, `false` or `_`) equals `v`; cases must share one kind and cover every value, or evaluation fails.
- **Loops**: `loop { body }` yields its `break value;`, and breaks share a kind. `while (c) statement` repeats while `c` holds, with no value; `break;` ends either. A bare or outside break is an error.
- **Block statement**: `{ statements }` at statement start, ending in `;` or a nested block; no value. Other `{` is a block expression.
- **Invariant**: every failure is a `Result` error with what, where, why and how; nothing throws.

## Structure

Modules, with dependencies flowing only downward:

- `result.ts`: the Result type and helpers. Depends on nothing.
- `errors.ts`: the ProjectError type. Depends on nothing.
- `tokenize.ts`: source text to tokens (integers, identifiers, keywords and symbols). Depends on the error and result modules.
- `scope.ts`: Scope, Binding, Reference and name resolution. Depends on nothing.
- `operations.ts`: pure checks and updates on integers, booleans and arrays, with no parser state. Depends on the error, result and scope modules.
- `ast.ts`: the syntax tree types. Depends on the error and operations modules.
- `parse.ts`: tokens to the tree, with syntax errors and checks that need no values. Depends on tokens, ast, operations, errors and result.
- `evaluate.ts`: runs the tree and makes every value check. Depends on ast, operations, scope, errors and result.
- `index.ts`: the public `interpretTuff` entry point that composes the stages.

The grammar rules in parse.ts are mutually recursive and call one another directly, since they share a module. Parsing never runs a value, so a loop or while runs its body from the same tree on each pass, and the body is parsed once.

## Potential Problems

- **Reference lifetime**: references are safe only while they target a visible name; any feature storing a reference past scope exit must re-check this.
- **Arrays are not values**: they cannot be copied, passed or returned, so never aliased. A skipped out-of-bounds index is still reported.
- **Deferred value checks**: a syntax error anywhere is reported before any value error. A program that ends without its final expression reports that error after its statements run.
- **Nested loop cost**: the step budget is shared by all loops and whiles, so nesting cannot multiply the work beyond 100,000 passes in total.
- **Statement-only breaks**: a `break` is a statement, so it cannot be an operand; it sits in a block, loop, while body, if branch or block expression.
- **Short-circuit in evaluation**: skipping is a run-time flag in `evaluate.ts`, so skipped operands and branches perform no writes or breaks while they are still checked.
- **Checked skipped code**: a skipped branch is still type-checked, so `if (true) 1 else 1 / 0` is an error.
- **Aliasing**: many `&mut` references may name one variable; no exclusivity rule rejects them. Writes are sequential, so this is safe today; a borrow rule is needed before concurrency.
- **Syntactic statement lookahead**: a token scan decides whether `if` or `{` starts a statement, so it must agree with the parser. Bracket pairs are computed once per parse. A dangling `else` binds to the nearest `if`.

## Security Concerns

Source text is untrusted input from any caller. Today the only risk is resource use, since there is no I/O and no user-defined function. Loops and whiles are the first source of unbounded work.

Controls in place:

- A nesting depth limit of 256 factors, blocks, array literals and if-statement chains, reported as a ProjectError.
- Checked integer arithmetic: any result outside the safe integer range is a ProjectError.
- Array indexes checked against the static length, reported as a ProjectError.
- A step budget of 100,000 passes shared by every loop and while in the program, nested or sequential, reported as a ProjectError.

Controls still required:

- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.

## Future Work

- Decide statement or expression from the parse itself, so no token lookahead is needed.
- Allow expression statements.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether references may point at booleans or at other references, both of which are rejected today.
- Decide whether `U8` should become its own kind, so values carry their width, rather than only a range check on literals.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-runs its body from the tree, so a loop costs passes times body length, and nested loops multiply.
- Each element write copies its array, and each whole-array assignment checks shape, so one write costs time proportional to the array's length. The step budget counts passes, not this work, so a loop of writes over a large array is the first array risk.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference walks the scope chain. This is cheap at current depths but grows with nesting.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
