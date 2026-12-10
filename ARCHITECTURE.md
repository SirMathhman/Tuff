# Tuff Architecture

## Definitions

- **Tuff program**: source text given to `executeTuff`. A program is a single expression, or a block: a block's statements may precede its final expression, and the block's value is that final expression's value; an empty block exits 0. The value rule should be compositional — a block nested anywhere behaves like a block at the top level. The target language is a small, safe scripting language whose result is the process exit code.
- **Exit code**: the integer a program evaluates to. A program's value is its exit code; a program with no value exits 0. Only finite integers are valid exit codes; anything else is a type error.
- **Result**: the `Ok<T> | Err<X>` monad. Every fallible function returns a `Result`; exceptions must never cross a module boundary.
- **TuffError**: a structured error carrying `kind` (a discriminant, ideally a union type), `message` (what), `context` (where/what caused it), `purpose` (why it is an error), and `fix` (how to make it go away). An error missing any field is a defect.
- **Compile vs runtime**: compile covers everything decided before execution (parse, name resolution, types); runtime covers behavior during execution (throws, exit codes).
- Invariants: the file-level import graph is a DAG; nothing imports `index.ts`; recursion within a file is fine, cycles between files are not.

## Structure

Dependency direction: `index.ts` → `runtime/` and `compiler/`; both → `types.ts`. `index.ts` only orchestrates: compile, then execute, then map to `Result`.

Planned modules (split `index.ts` when a second module appears or it passes ~300 lines):

- `types.ts` — `Result`, `Ok`/`Err` constructors, the `TuffError` union with all `kind` variants.
- `compiler/` — `parser.ts` (source to AST), `checker.ts` (names and types), `emitter.ts` (AST to runnable JavaScript). Each stage returns `Result`; the parser produces an AST, never concatenated source text.
- `runtime/` — `executor.ts` (runs emitted code with injected host bindings), `host.ts` (the `process` stub and `args`).
- `index.ts` — the public `executeTuff` API and nothing else.

The compiler stage boundary is semantic: a program is rejected at the earliest stage that can see the defect (parse, then name, then type), never by an accidental runtime throw.

## Potential Problems

- The error interface is named `Error`, shadowing JavaScript's global; the `TuffError` union promised in Definitions is not yet the real type, and the shadow makes `instanceof Error` checks inside the runtime ambiguous.
- The block-value rule is not compositional: a nested block (`{ { 1 } }`) is rejected as "not a single expression". The rule should be recursive — a block anywhere takes its value from its final expression — which a real emitter gets by emitting block statements as expressions instead of splicing preamble text.
- One error (`notASingleExpression`) covers two distinct defects: a top-level program that is not one expression, and a block that does not end in one. The message misleads the second case; sub-kinds should report each.
- The shape gate also hides parse defects: `createSourceFile` recovers from invalid syntax, so a program with both a syntax error and a broken shape (e.g. `let y = { let x = 1; &x }; *y`) reports "not a single expression" instead of its syntax error. Parse diagnostics must be checked before any shape gate, per the stage-boundary rule.
- `transpileModule` diagnostics are syntactic only; semantic defects (undefined names, type mismatches) surface as runtime throws until a checker exists.
- The generated code is transpiled twice per call (diagnostics pass, then execute pass); one transpile should serve both.
- Empty `compilerOptions` leaves `target` at the compiler's old default; pin options explicitly to avoid silent downleveling.
- Pathological input (extremely deep nesting) can overflow the stack inside the compiler API; the compiler boundary must convert such failures into `Err`, not exceptions.

## Security Concerns

- Trust boundary: Tuff source is untrusted input. It currently runs through `new Function` with full Bun/Node privileges — filesystem, network, and process access are all reachable. This is arbitrary code execution by design of the current stub, not a finished security model.
- Required controls (all missing): sandboxed execution (worker thread or `vm` with no ambient globals), a capability-based host API where only explicitly injected bindings (`process` stub, `args`) are reachable, and resource limits (time, memory, output size).
- Untrusted source is also untrusted parser input: the future lexer/parser must tolerate adversarial input (deep recursion, huge files) without crashing the host.
- No network or model-sourced input is accepted yet; if `executeTuff` ever receives model-generated source, treat it as adversarial at every stage, including prompt-injection-shaped comments or identifiers.

## Future Work

- A real Tuff frontend — lexer, parser to AST, checker, emitter — replacing "Tuff is TypeScript" with an actual language boundary.
- `TuffError`: rename the `Error` interface, move it into `types.ts`, and make it a union with compile sub-kinds (`parse`, `name`, `type`) so callers can branch on defect class without shadowing the global `Error`.
- Sandboxed execution with capability injection, per the Security Concerns section.
- A CLI entry point mapping `Err` to a nonzero exit plus printed diagnostics.
- Package scripts (`test`, `lint`) and a lint config enforcing the file-size limit and directory limits.

## Performance

- `ts.transpileModule` runs on every `executeTuff` call; if the API grows to run many programs, cache compiled modules keyed by source text.
- `new Function` compiles per call; the same cache feeds it.
- The future parser and checker must be linear in source size; deep expression nesting risks stack overflow, so prefer an explicit work stack over deep recursion in the parser.