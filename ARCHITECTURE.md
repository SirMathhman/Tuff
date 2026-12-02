# Tuff Architecture

Tuff is a small interpreter: source text in, `Result<number | bigint, ProjectError>` out. It performs no I/O and has no globals. Its only repetition is `loop`, `while` and calls, which draw on one step budget for the whole program, and array element copies draw on it too. The only inputs are the source string and the limits the interpreter enforces.

## Definitions

Errors are `Result` values: a code, what, where, why and how.

- **Integer and type**: digits with an optional range-checked suffix (`U8` to `I64`). Typed: suffixed literals, `Bool`s, comparisons and typed bindings; an untyped integer takes the type it meets. Values beyond 2^53-1 are BigInts.
- **Binding**: a name, value and `mutable` flag. Annotations are checked; unannotated integers are I32.
- **Array**: `[a, b]` has type `[T; n]`; elements share one type.
- **Reference**: `&x` is `*T`, `&mut x` is `*mut T`; only `*mut` permits `*y = expr;`.
- **Operators and branches**: `!`, `&&`, `||` take booleans and short-circuit; comparisons take integers. `if` needs a boolean condition and a matching `else`. `match` takes the first matching case and is exhaustive.
- **Function**: `fn NAME(p : T, ...) [: T] => value;` may call itself, not later functions, and sees enclosing bindings at call time. Return type NAME is the struct the body's `this` builds.
- **Loops**: `loop` ends with `break value;`; breaks share a kind. `while` yields no value.
- **Struct**: `struct NAME { [mut] f : T, ... }` declares fields; `NAME { f : v }` builds one; `s.f = v` writes only when `f` and `s` are `mut`. Structs hold values, never references.
- **This**: a bare `this` is a struct of its block's bindings, named after its function, with the block's functions as members called as `value.NAME(ARGS)`. `NAME.this` is NAME's body struct, inside NAME's body. `this.NAME` is a plain `NAME`.
- **Block statement**: `{ statements }` is a statement at statement start, and an expression elsewhere.

## Structure

Each stage is a directory under `src/`. Dependencies point one way, and `eslint.config.js` enforces these zones:

- `src/shared/`: the Result and ProjectError types, type names, the syntax tree, scopes, struct resolution, and pure operations on integers, booleans and arrays. Imports no stage.
- `src/tokenize/`: source text to tokens. Imports shared only.
- `src/parse/`: tokens to the syntax tree. Imports tokenize and shared; never check or evaluate.
- `src/check/`: static checks over the syntax tree. Imports shared; never parse or evaluate.
- `src/evaluate/`: runs the syntax tree. Imports shared; never parse or check.
- `src/index.ts`: the public `interpretTuff` entry point. It runs tokenize, parse, check and evaluate in order and stops at the first error.

Within a stage, each statement and expression module reaches the other through entry points held in the stage's state module, so no module imports one that imports it back (`import-x/no-cycle` enforces this). Parsing runs no value, so loops run their body from the same tree.

## Potential Problems

- **Reference lifetime**: a reference is safe only while its target is visible. A call may not return one, and a struct never holds one.
- **Checked order**: syntax, then type, then value errors. The checker must mirror the evaluator's scopes and checks. A self-named body is checked twice; the second pass keeps the struct's identity but replaces its members with that pass's signatures.
- **Shared step budget**: loops, whiles, calls and array element copies share 100,000 steps.
- **Mixed kinds**: mixing kinds in one array, if or loop is a static error; an unknown kind waits for run time.
- **Statement-only breaks**: a `break` is a statement, so it is never an operand.
- **Short-circuit in evaluation**: skipped operands, branches and calls perform no writes, breaks or calls, but are still value-checked: `if (true) 1 else 1 / 0` fails.
- **Aliasing**: many `&mut` references may name one variable, with no exclusivity rule; writes are sequential, so a borrow rule is needed before concurrency.
- **Syntactic statement lookahead**: a token scan decides whether `if` or `{` starts a statement, so it must agree with the parser. A dangling `else` binds to the nearest `if`.
- **Struct identity and members**: the checker's declaration object is the one the evaluator binds, so struct types match by identity. A struct's members read its block live, so the checker rejects any member that writes outside itself.
- **Field paths**: a field cannot follow an index, a reference to a struct cannot be read or written, and a struct cannot contain itself.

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
- Range-check the untyped integers of a bare 'this' statically, as a typed binding is checked, rather than at run time.
- Let any struct value take a method call, and make members functions of its fields, so no struct keeps a live block.

## Performance

- The tokenizer is linear in source length, using a sticky regular expression.
- Each loop or while pass re-runs its body from the tree, so a loop costs passes times body length, and nested loops multiply.
- Each call re-runs its body from the tree and allocates a scope with three Maps. Exponential recursion is cut off by the step budget, not by time.
- Each element write copies its array, and each whole-array assignment checks shape, so one write costs time proportional to the array's length.
- Each block allocates three new Maps, for bindings, functions and structs, so deep nesting allocates one scope per level.
- Each read of a reference goes straight to its target scope, so it costs one map lookup. Finding the reference's own name still walks the scope chain.
- Statement lookahead reads precomputed bracket pairs, so each check costs time proportional to its nesting depth, not the source length.
- Profile before optimizing any of the above.
