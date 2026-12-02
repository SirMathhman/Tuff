# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop` and `while`, which draw on one step budget for the whole program. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Token**: integer, identifier, keyword, or punctuation; the keywords and symbols are listed once, in tokenize.ts.
- **Scope**: a block's bindings and a link to the enclosing scope.
- **Binding**: value, `mutable` flag and fixed kind (integer, boolean, reference or array); only `let mut` bindings are assignable. As the result, `true` is 1 and `false` is 0.
- **Array**: `[a, b]` has a static size, one element kind and may nest; created only by literals, indexed as `a[i]` with checks.
- **Reference**: names a variable, so reads see its latest value. `&mut` permits `*y = expr;`, `&` reads only; only integer variables are targets.
- **Logical operator**: `!`, `&&`, `||` take booleans and short-circuit, assigning nothing in a skipped operand.
- **Comparison**: `<`, `<=`, `>`, `>=` take integers; `==`, `!=` take one kind. No chaining.
- **If**: an expression needs a boolean `c`, a required `else` and one kind for both branches. A statement needs one-statement branches and an optional `else`.
- **Loop**: `loop { body }` yields the value of its `break value;`. Breaks share a kind; a break outside a loop, or without a value, is an error.
- **While**: `while (c) statement` repeats while boolean `c` holds, with a one-statement body. It has no value; `break;` ends it.
- **Block statement**: `{ statements }` at statement start, ending in `;` or a nested block statement; no value. Other `{` is a block expression, as in `{ 2 + 3 } * 4`.
- **Invariant**: every failure is a `Result` error with what, where, why and how; nothing throws.

## Structure

Modules, with dependencies flowing only downward:

- `result.ts`: the Result type and helpers. Depends on nothing.
- `errors.ts`: the ProjectError type. Depends on nothing.
- `tokenize.ts`: source text to tokens. Depends on the error and result modules.
- `scope.ts`: Scope, Binding, Reference and name resolution. Depends on nothing.
- `parse.ts`: the recursive-descent grammar. Depends on tokens, scope, errors and result.
- `index.ts`: the public `interpretTuff` entry point that composes the stages.

Grammar rules are mutually recursive. They reach one another through entry points held in the explicit parser state (tokens, position, nesting depth, current scope, the skipping flag, the innermost loop frame and the rule entry points), not through closure variables or module imports. A rule module therefore never imports a module that imports it back, and the grammar may be split across files.

The target is for `parse.ts` to emit an AST and a separate `evaluate.ts` to run it. Until then the parser evaluates as it reads. A loop or while is run by re-parsing its body from the saved position on each pass, which is the stopgap for the AST: when the AST exists, `evaluate.ts` walks the body once per pass and the body is parsed once.

## Potential Problems

- **Reference lifetime**: references are safe only because a reference may target a visible name. Any feature that stores references past scope exit must re-check this.
- **Arrays are not values**: they cannot be copied, passed or returned, so never aliased. A skipped out-of-bounds index is still reported.
- **Eager evaluation**: evaluation happens during parsing, so a construct cannot be validated before it runs; loops re-check their body on every pass.
- **Nested loop cost**: the step budget is shared by all loops and whiles, so nesting cannot multiply the work beyond 100,000 passes in total.
- **Statement-only breaks**: a `break` is a statement, so it cannot be an operand. It sits in a block, a loop or while body, an if-statement branch or a block expression.
- **Short-circuit in the parser**: skipping is a parse-time flag, so the evaluation rules for `&&`, `||` and `if` live in `parse.ts`. They must move to `evaluate.ts` with the AST.
- **Checked skipped code**: a skipped branch is still type-checked, so `if (true) 1 else 1 / 0` is an error.
- **Aliasing**: any number of `&mut` references may name one variable, and no exclusivity rule rejects them. Writes run sequentially, so this is safe today; a borrow rule is needed before any concurrency.
- **Syntactic statement lookahead**: whether an `if` or `{` starts a statement is decided by scanning tokens, not by parsing, so the scan and the parser must agree. Bracket pairs are computed once per parse. A dangling `else` binds to the nearest `if`.

## Security Concerns

Source text is untrusted input from any caller. Today the only risk is resource use, since there is no I/O and no user-defined function. Loops and whiles are the first source of unbounded work.

Controls in place:

- A nesting depth limit of 256 factors, blocks and if-statement chains, reported as a ProjectError.
- Checked integer arithmetic: any result outside the safe integer range is a ProjectError.
- Array indexes checked against the static length, reported as a ProjectError.
- A step budget of 100,000 passes shared by every loop and while in the program, nested or sequential, reported as a ProjectError.

Controls still required:

- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.

## Future Work

- Emit an AST from the parser and evaluate it in its own module, so loops run without re-parsing.
- Decide statement or expression from the parse itself, so no token lookahead is needed.
- Allow expression statements.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether references may point at booleans or at other references, both of which are rejected today.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-parses its body, so a loop costs passes times body length, and nested loops multiply.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference walks the scope chain. This is cheap at current depths but grows with nesting.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
