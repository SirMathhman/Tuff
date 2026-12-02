# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number, ProjectError>` out. It performs no I/O, has no globals and no loops. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

- **Token**: an integer, an identifier, a keyword (`let`, `mut`, `true`, `false`) or punctuation. Only the tokenizer produces tokens.
- **Scope**: the bindings of one block plus a link to the enclosing scope. Each block opens exactly one scope.
- **Binding**: a value plus a `mutable` flag. Only `let mut` bindings may be assigned after declaration, by name or through a `&mut` reference. A binding keeps its kind (integer, boolean or reference). A boolean takes no arithmetic; as the final result `true` is 1 and `false` is 0.
- **Reference**: a value that names a (scope, name) pair rather than copying a number. Reads resolve it at the moment of use, so `*y` sees the latest assignment. A `&mut` reference also permits writes through it with `*y = expr;`; a `&` reference permits reads only. Today a reference may point only at an integer variable.
- **Logical operator**: `!`, `&&` and `||` take booleans only. `&&` and `||` short-circuit: the right operand is skipped when the left decides the result. A skipped operand is still parsed and type-checked, but performs no assignment.
- **Comparison**: `<`, `<=`, `>` and `>=` take integers; `==` and `!=` take two values of the same kind. A comparison yields a boolean and does not chain, so `1 < 2 < 3` is an error.
- **Invariant**: every failure is returned as a `Result` error with what, where, why and how. Nothing throws.

## Structure

Modules, with dependencies flowing only downward:

- `result.ts`: the Result type and helpers. Depends on nothing.
- `errors.ts`: the ProjectError type. Depends on nothing.
- `tokenize.ts`: source text to tokens. Depends on the error and result modules.
- `scope.ts`: Scope, Binding, Reference and name resolution. Depends on nothing.
- `parse.ts`: the recursive-descent grammar. Depends on tokens, scope, errors and result.
- `index.ts`: the public `interpretTuff` entry point that composes the stages.

Grammar rules are mutually recursive. They reach one another through entry points held in the explicit parser state (tokens, position, nesting depth, current scope, the skipping flag and the rule entry points), not through closure variables or module imports. A rule module therefore never imports a module that imports it back, and the grammar may be split across files.

The target is for `parse.ts` to emit an AST and a separate `evaluate.ts` to run it. Until then the parser evaluates as it reads.

## Potential Problems

- **Reference lifetime**: references are safe only because a reference may target a visible name. Any feature that stores references past scope exit must re-check this.
- **Eager evaluation**: because evaluation happens during parsing, a future construct such as a function or loop cannot be validated before it runs.
- **Short-circuit in the parser**: skipping is a parse-time flag, so the evaluation rule for `&&` and `||` lives in `parse.ts`. It must move to `evaluate.ts` with the AST.
- **Aliasing**: any number of `&mut` references may name one variable, and no exclusivity rule rejects them. Writes run sequentially, so this is safe today; a borrow rule is needed before any concurrency.

## Security Concerns

Source text is untrusted input from any caller. Today the only risk is resource use, since there is no I/O, no loop and no user-defined function.

Controls in place:

- A nesting depth limit of 256 factors, reported as a ProjectError.
- Checked integer arithmetic: any result outside the safe integer range is a ProjectError.

Controls still required:

- A step budget once loops exist.
- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.

## Future Work

- Emit an AST from the parser and evaluate it in its own module.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether references may point at booleans or at other references, both of which are rejected today.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each block allocates a new Map, so deep nesting allocates one scope per level.
- Each read of a reference walks the scope chain. This is cheap at current depths but grows with nesting.
- Profile before optimizing any of the above.
