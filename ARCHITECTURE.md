# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop`, which draws on one step budget for the whole program. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Token**: integer, identifier, keyword (`let`, `mut`, `true`, `false`, `if`, `else`, `loop`, `break`), or punctuation.
- **Scope**: one block's bindings and a link to the enclosing scope.
- **Binding**: value, `mutable` flag and fixed kind (integer, boolean or reference); only `let mut` bindings are assignable. As the result, `true` is 1 and `false` is 0.
- **Reference**: names a (scope, name) pair, so reads see the latest value. `&mut` permits `*y = expr;`, `&` reads only, and only integer variables are targets.
- **Logical operator**: `!`, `&&`, `||` take booleans; `&&` and `||` short-circuit without assigning a skipped operand.
- **Comparison**: `<`, `<=`, `>`, `>=` take integers; `==`, `!=` take one kind. Results do not chain (`1 < 2 < 3` is an error).
- **If expression**: `if (condition) a else b`: a parenthesised boolean condition, a required `else`, one kind for both branches, and the other branch is skipped.
- **Loop**: `loop { body }` repeats its body until a `break value;` runs for the innermost loop, and that value is the loop's value; the rest of the body is skipped. Breaks in one loop share a kind, and a break outside a loop or without a value is an error.
- **Block statement**: `{ statements }` at statement start whose body ends in `;` or a nested block statement: fresh scope, no value, optional `;`. Other `{` is a block expression, as in `{ 2 + 3 } * 4`.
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

The target is for `parse.ts` to emit an AST and a separate `evaluate.ts` to run it. Until then the parser evaluates as it reads. A loop is run by re-parsing its body from the saved position on each pass, which is the stopgap for the AST: when the AST exists, `evaluate.ts` walks the loop body once per pass and the body is parsed once.

## Potential Problems

- **Reference lifetime**: references are safe only because a reference may target a visible name. Any feature that stores references past scope exit must re-check this.
- **Eager evaluation**: evaluation happens during parsing, so a construct cannot be validated before it runs; loops re-check their body on every pass.
- **Nested loop cost**: the step budget is shared by all loops, so nested loops cannot multiply the work beyond 100,000 passes in total.
- **Loop-only breaks**: a `break` is a statement, not an expression, so a conditional break must sit inside a binding such as `let k = if (c) { break n; 0 } else 0;`.
- **Short-circuit in the parser**: skipping is a parse-time flag, so the evaluation rules for `&&`, `||` and `if` live in `parse.ts`. They must move to `evaluate.ts` with the AST.
- **Checked skipped code**: a skipped branch is still type-checked, so `if (true) 1 else 1 / 0` is an error. Skipping is not the same as not parsing.
- **Aliasing**: any number of `&mut` references may name one variable, and no exclusivity rule rejects them. Writes run sequentially, so this is safe today; a borrow rule is needed before any concurrency.

## Security Concerns

Source text is untrusted input from any caller. Today the only risk is resource use, since there is no I/O and no user-defined function. Loops are the first source of unbounded work.

Controls in place:

- A nesting depth limit of 256 factors and blocks, reported as a ProjectError.
- Checked integer arithmetic: any result outside the safe integer range is a ProjectError.
- A step budget of 100,000 loop passes shared by every loop in the program, nested or sequential, reported as a ProjectError.

Controls still required:

- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.

## Future Work

- Emit an AST from the parser and evaluate it in its own module, so loops run without re-parsing.
- Allow expression statements, so a conditional break needs no binding.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether references may point at booleans or at other references, both of which are rejected today.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop pass re-parses the body, so a loop costs passes times body length, and nested loops multiply.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference walks the scope chain. This is cheap at current depths but grows with nesting.
- Profile before optimizing any of the above.
