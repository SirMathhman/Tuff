# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number | bigint, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop`, `while` and calls, which draw on one step budget for the whole program, and array element copies draw on it too. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

Failures are `Result` errors with a code, what, where, why and how; nothing throws.

- **Integer and type**: digits with an optional range-checked suffix (`U8` to `I64`). A suffixed literal, `Bool`, comparison or typed binding has a type; an untyped integer takes the type it meets. Values beyond 2^53-1 are BigInts, which never mix with plain integers.
- **Binding**: a name, value and `mutable` flag. Stores are checked against annotations; unannotated integers are I32.
- **Array**: `[a, b]` has type `[T; n]`; elements share one type.
- **Reference**: `&x` has type `*T`, `&mut x` has `*mut T`; only `*mut` permits `*y = expr;`.
- **Operators and branches**: `!`, `&&`, `||` take booleans and short-circuit; comparisons take integers and do not chain. `if` needs a boolean condition and a matching required `else`. `match` takes the first matching case and covers every value.
- **Function**: `fn NAME(p : T, ...) [: T] => value;` may call itself, not later functions, so mutual recursion is impossible. Bodies see enclosing bindings as they are at call time.
- **Loops**: `loop { body }` ends with `break value;`; breaks share a kind. `while` yields no value.
- **Struct**: `struct NAME { [mut] f : T, ... }` declares fields; `NAME { f : v }` builds one; `s.f = v` writes only when `f` and `s` are `mut`. Structs copy on bind.
- **This**: `this.x` and `this.f(args)` are plain `x` and `f(args)`, under the same rules.
- **Block statement**: `{ statements }` at statement start has no value; elsewhere it is an expression.

## Structure

Stages sit in `src/` by directory. Dependencies flow only downward, and lint enforces it:

- `result.ts`, `errors.ts`, `types.ts`: the Result type, the ProjectError type, and type names with static types and Operand. Depend on nothing.
- `tokenize.ts`: source text to tokens. Depends on the error and result modules.
- `resolve.ts`: resolves struct names in a type through a caller's lookup. Depends on errors, result and types.
- `scope.ts`: Scope, Binding, Reference, FunctionDef, struct and array values, and name lookup. Depends on ast and types.
- `operations.ts`: pure checks and updates on integers, booleans and arrays, with no parser state. Depends on the error, result, scope and types modules.
- `ast.ts`: the syntax tree types. Depends on types and errors.
- `typeState.ts`, `typeStatements.ts`, `typeStructs.ts`, `typecheck.ts`: checker state, statement rules, struct declarations, and expression rules with the program check. Depends on ast, operations, resolve, types, errors and result.
- `parseState.ts`, `parseStatements.ts`, `parseExpressions.ts`, `parse.ts`: parser state, statement rules, expression rules, and the program entry. Depends on tokenize, operations, ast, types, errors and result.
- `evalState.ts`, `evalStatements.ts`, `calls.ts`, `evaluate.ts`: evaluator state, statement rules, call rules, and expression rules with the program entry. Depends on ast, operations, resolve, scope, types, errors and result.
- `index.ts`: the public `interpretTuff` entry point, which runs the stages in order and stops at the first error.

Each rule module reaches expression rules through entry points in its state, so no module imports one that imports it back. Parsing runs no value, so loops run their body from the same tree.

## Potential Problems

- **Reference lifetime**: references are safe only while they target a visible name. A call may not return a reference into its own scope.
- **Checked order**: syntax, then type, then value errors. The checker must mirror the evaluator's scopes, and its duplicate arity and name checks must agree with the evaluator's.
- **Shared step budget**: loops, whiles, calls and array element copies share 100,000 steps.
- **Mixed kinds**: mixing kinds in one array, if or loop is a static error; a value of unknown kind waits for run time.
- **Statement-only breaks**: a `break` is a statement, so it cannot be an operand.
- **Short-circuit in evaluation**: skipped operands, branches and calls perform no writes, breaks or calls, but are still value-checked: `if (true) 1 else 1 / 0` fails.
- **Aliasing**: many `&mut` references may name one variable, with no exclusivity rule. Writes are sequential, so this is safe today; a borrow rule is needed before concurrency.
- **Syntactic statement lookahead**: a token scan decides whether `if` or `{` starts a statement, so it must agree with the parser. A dangling `else` binds to the nearest `if`.
- **Struct identity**: the checker builds each struct's declaration object and records it for the evaluator, which binds that same object, so a struct type is matched by identity in both stages.
- **Field paths**: a field cannot follow an index or a call, a reference to a struct cannot be read or written, and a struct cannot contain itself.

## Security Concerns

Source text is untrusted input from any caller, including text a model generated. The main risk is resource use, since there is no I/O. Loops, whiles and calls are the sources of unbounded work, and all three are bounded by the step budget. A prompt-injected program can at most waste steps or return a wrong number.

Controls in place:

- A nesting depth limit of 256 factors, blocks, array literals and if-statement chains, reported as a ProjectError.
- A call-depth limit of 256, with one step charged per call; a call in an untaken branch is not run, so it cannot recurse without end.
- Checked integer arithmetic: a plain result outside the safe integer range, or a BigInt result outside the 64-bit range, is a ProjectError.
- Array indexes checked against the static length, reported as a ProjectError.
- A step budget of 100,000 steps shared by every loop, while, call and array element copy in the program.
- A cap of 100,000 characters on source length, reported as a ProjectError before tokenizing.

Controls still required:

- Treatment of interpreter output as data. Tuff must never reach a file, network or tool without an explicit capability.
- A test that the deepest permitted call nesting, with the deepest argument nesting, stays within the host call stack.

## Future Work

- Resolve names in assignments, references and indexes statically in the checker, as variable reads are.
- Move the value types out of scope.ts into a values module that depends on nothing, using a ts-morph script.
- Decide statement or expression from the parse itself, so no token lookahead is needed.
- Allow expression statements, so a call can run for its effect.
- Split index.test.ts by feature, so the test file stays small.
- Decide whether arbitrary-precision integers should replace the overflow error if it proves too restrictive.
- Decide whether a Bool reference should be rejected when taken, and whether references may point at other references.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-runs its body from the tree, so a loop costs passes times body length, and nested loops multiply.
- Each call re-runs its body from the tree and allocates a scope with three Maps. Exponential recursion is cut off by the step budget, not by time.
- Each element write copies its array, and each whole-array assignment checks shape, so one write costs time proportional to the array's length.
- Each block allocates three new Maps, for bindings, functions and structs, so deep nesting allocates one scope per level.
- Each read of a reference goes straight to its target scope, so it costs one map lookup. Finding the reference's own name still walks the scope chain.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
