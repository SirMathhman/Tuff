# Tuff Architecture

## Definitions

- **Tuff program**: a statement sequence ending in an expression; a single-block program takes the block's statements. Statements are `let` and `let mut` bindings, block statements (value discarded), and expression statements; `;` is optional before `}` or end of program.
- **Assignment**: an expression whose value is the assigned value; permitted to `let mut` bindings, mutable-reference dereferences, and `let mut` array elements.
- **Block expression**: `{ ... }` in expression position; its value is its final expression.
- **Literals and operators**: `'c'` evaluates to its Unicode code point; array literals are homogeneous. Operators check operand kinds — arithmetic on numbers, logical on booleans — rejecting known mismatches; untypeable operands suit every kind.
- **References**: `&E` borrows (a snapshot), `&mut E` aliases a mutable variable (supporting `*y = v`), `*E` dereferences. A block-local reference cannot outlive its block; a reference is never a valid program value.
- **Exit code**: the finite integer a program evaluates to; anything else is a type error, except booleans (true → 1, false → 0). A program with no value exits with `process.exit`'s code.
- **Result**: the `Ok<T> | Err<X>` monad every fallible function returns; throw statements are banned project-wide, and exceptions must never cross a module boundary.
- **TuffError**: a structured error carrying `kind`, `message` (what), `context` (cause), `purpose` (why), and `fix` (how). An error missing any field is a defect.
- **Compile vs runtime**: compile covers everything decided before execution (parse, names, references, types); runtime covers behavior during execution (throws, exit codes).
- Invariants: the file-level import graph is a DAG; nothing imports `index.ts`; within-file recursion is fine, cross-file cycles are not.

## Structure

Dependency direction: `index.ts` → `compiler/` and `runtime/`; everything → `types.ts`. `index.ts` only orchestrates: parse → check → emit → execute → map the program's value to `Result`.

Modules:

- `types.ts` — `Result`, `Ok`/`Err`, the `ok`/`err` constructors, and the error interface (rename to `TuffError`; see Future Work).
- `compiler/ast.ts` — the AST node interfaces.
- `compiler/lexer.ts` — the tokenizer.
- `compiler/parser.ts` — recursive-descent parser producing the AST; internal failures are `Result` values, converted to `Err` at the exported boundary.
- `compiler/checker.ts` — scope tracking and name resolution, mutability and assignment rules, reference and escape rules, operator operand kinds, program and block shape.
- `compiler/emitter.ts` — AST to JavaScript function body; references box as `{ value }`, block expressions as IIFEs, compound expressions fully parenthesized.
- `runtime/host.ts` — the `process` stub and `args`.
- `runtime/executor.ts` — runs emitted code with the host bindings injected.
- `index.ts` — the public `executeTuff` API and nothing else.

The compiler stage boundary is semantic: a program is rejected at the earliest stage that can see the defect (parse, then names, then references and types), never by an accidental runtime throw.

Size and tooling: TypeScript files warn past 500 effective lines and functions past 100 (`max-lines`, `max-lines-per-function`, warning level: limits inform decisions, they do not force splits); every folder holds at most 10 direct files and subdirectories, review-enforced because no linter rule expresses it. The root sits at the file limit; new top-level concerns belong in subdirectories. ESLint errors on throw statements, class declarations, exports missing JSDoc, and `null` as a type: failures are `Result` values; behavior uses plain functions and interfaces. `bun run lint` and `bunx tsc --noEmit` gate changes.

## Potential Problems

- Escape checking runs only at `let` initialization; references flowing through call arguments, binary operands, or array elements are unchecked.
- The duplicate-binding message claims a name was declared twice even when the first binding is runtime-provided: `let process = 1` reports that `process` is declared twice.
- The shape check runs before statement checking, so an inner defect is masked; the checker reports only its first defect.
- The `Error` interface shadows JavaScript's global; `runtime/executor.ts` needs a type-import alias to keep `instanceof Error` pointing at the global.
- The emitter has no exception boundary: unlike parser and checker, `emitProgram` can throw across a module boundary.
- Pathological nesting can overflow the stack in lexer, parser, checker, or emitter recursion; every boundary must convert that into `Err`.
- One test still asserts against a dead stub's error message (`'=>' expected`); it should pin the real parse error instead.
- The class ban's closure factories structurally trip `max-lines-per-function` — the rule counts inner functions toward the container — so `createParser` carries a standing warning; clearing it means threading parser state through parameters.
- Indexing past a value's end silently exits 0: `args[10]` evaluates to undefined, and an undefined final value flows through the no-value exit path — JavaScript semantics, unchecked.
- `true`/`false` are literals in expression position but not keywords elsewhere: `let true = 1` fails with a runtime JS SyntaxError instead of a compile error, and `args.true` silently exits 0. Operand-kind checks cover `+ - * / %` (unary and binary) and `|| && !`, but not the comparisons, which still coerce under JavaScript semantics (`1 < true` => 0).

## Security Concerns

- Trust boundary: Tuff source is untrusted input. It runs through `new Function` with full Bun/Node privileges — filesystem, network, and process access are all reachable, and member access or calls on host bindings (`args.constructor`, `process.exit.constructor`) reach arbitrary JS internals. This is arbitrary code execution by design of the current stub, not a finished security model.
- Required controls (all missing): sandboxed execution (worker thread or `vm` with no ambient globals), a capability-based host API where only explicitly injected bindings (`process` stub, `args`) are reachable, and resource limits (time, memory, output size).
- Untrusted source is also untrusted parser input: the lexer and parser must tolerate adversarial input (deep recursion, huge files) without crashing the host.
- No network or model-sourced input is accepted yet; if `executeTuff` ever receives model-generated source, treat it as adversarial at every stage, including prompt-injection-shaped comments or identifiers.

## Future Work

- Track reference types through every expression position so escape errors are caught wherever a reference flows, not only at `let` initialization.
- Report multiple diagnostics per program instead of failing on the first defect.
- Static types for program values, so non-integer values are rejected at compile time rather than as runtime type errors, and operator checks see each binding's kind through its name.
- Rename `Error` to `TuffError` and make `kind` a union with sub-kinds (`parse`, `name`, `escape`, `type`) so callers can branch on defect class.
- Sandboxed execution with capability injection, per the Security Concerns section.
- A CLI entry point mapping `Err` to a nonzero exit plus printed diagnostics.
- A `test` script running `bun test`.

## Performance

- `new Function` compiles per call; if the API grows to run many programs, cache compiled modules keyed by source text.
- Lexer, parser, checker, and emitter should be linear in source size; deep nesting risks stack overflow, so prefer an explicit work stack over deep recursion where depth is unbounded.