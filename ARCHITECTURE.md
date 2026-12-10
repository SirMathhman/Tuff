# Tuff Architecture

## Definitions

- **Tuff program**: a statement sequence ending in an expression; a single-block program takes its statements: `let`/`let mut` bindings, `fn` and `struct` declarations, blocks (value discarded), expression statements, and while loops; `;` is optional before `}`, end of program, or after `}`.
- **Assignment**: an expression whose value is the assigned value; permitted to `let mut` bindings, mutable-reference dereferences, `let mut` array elements, and `mut` fields.
- **Block and if expressions**: `{ ... }` takes its final expression's value; `if (c) a else b` selects a branch, else required (no unit value).
- **Literals and operators**: `'c'` evaluates to its Unicode code point; array literals are homogeneous. Kind rules: arithmetic/ordering on numbers, logical on booleans, equality and if branches on matching kinds, conditions on boolean; untypeable operands suit every kind.
- **References**: `&E` borrows (a snapshot), `&mut E` aliases a mutable variable, `*E` dereferences. Block-local references cannot outlive their blocks; references are never valid program values.
- **Exit code**: the finite integer a program evaluates to; anything else is a type error, except booleans (true → 1, false → 0). A valueless program exits with `process.exit`'s code.
- **Result**: the `Ok<T> | Err<X>` monad every fallible function returns; throw statements are banned; exceptions must never cross a module boundary.
- **TuffError**: a structured error carrying `kind`, `message` (what), `context` (cause), `purpose` (why), `fix` (how); missing any field is a defect.
- **Compile vs runtime**: compile decides everything before execution; runtime is what remains.
- Invariants: the file-level import graph is a DAG (within-file recursion is fine); nothing imports `index.ts`.

### Structs

- A declaration `struct Name { [mut] field : Type, ... }` contributes no value. Struct names live in a program-wide, hoisted type namespace — unlike `fn` names, they are not scope-local. A name declared twice, or a field name repeated within one declaration, is a defect.
- A literal `Name { field : value, ... }` initializes every declared field exactly once: no unknown field, no field twice, no field missing; each value satisfies its field's declared type.
- A field declared `mut` is assignable through a struct value held by a `let mut` binding, and the assigned value must satisfy the field's declared type; a field declared without `mut` is read-only. A member access naming a field the value's struct does not declare is a compile error. A reference pointee type or an array element type cannot name a struct yet; see Future Work.
- A struct annotation accepts any expression whose value is that struct — a literal, a variable, a call, a dereference, or a branch — resolving struct-ness through the expression, not through three fixed syntactic forms.
- `is Name` is exact: every struct value carries a hidden name brand (Tuff identifiers cannot contain `$`, so a brand cannot collide), and only a value branded as that struct passes; a reference box or any other object is not one.

## Structure

Dependency direction: `index.ts` → `compiler/` and `runtime/`; everything → `types.ts`. `index.ts` only orchestrates: parse → check → emit → execute → map the value to `Result`. The checker prepares the struct table before any statement is checked.

Modules:

- `types.ts` — `Result`, `Ok`/`Err`, the `ok`/`err` constructors, and the error interface (rename to `TuffError`; see Future Work).
- `compiler/ast.ts`, `compiler/kinds.ts` — the AST node interfaces; element kinds, operator tables, operand-kind checks.
- `compiler/lexer.ts`, `compiler/parser.ts` — the tokenizer and the recursive-descent parser producing the AST; internal failures are `Result` values, converted to `Err` at the exported boundary.
- `compiler/scopes.ts`, `compiler/annotations.ts` — the scope/binding model and the annotation checks.
- `compiler/structs.ts` — the program-wide struct table: it collects every declaration, resolves the struct an expression is, and verifies every struct name written resolves.
- `compiler/checker.ts` — program and statement checking: scope tracking, name resolution, mutability, escape, function declarations, and return type inference.
- `compiler/check-expressions.ts` — the expression dispatcher and per-kind checks; it takes the statement checker and function registrar as parameters (the block-expression bridge), keeping the graph acyclic.
- `compiler/emitter.ts` — AST to JavaScript function body; references box as `{ value }`, block expressions as IIFEs, compound expressions fully parenthesized; struct values are plain objects carrying a hidden name brand.
- `runtime/` — `host.ts` (`process` stub, `args`) and `executor.ts` (runs emitted code with host bindings).
- `index.ts` — the public `executeTuff` API only.

The compiler stage boundary is semantic: a program is rejected at the earliest stage that can see the defect (parse, names, references, types), never by an accidental runtime throw.

### Size and tooling

TypeScript files warn past 500 effective lines and functions past 100 (warning level: limits inform decisions, they do not force splits); every folder holds at most 10 direct files and subdirectories (review-enforced). The root sits at the file limit; new top-level concerns belong in subdirectories. ESLint errors on throw statements, class declarations, inline type literals, exports missing JSDoc, and `null` as a type. The class ban's closure factories structurally trip `max-lines-per-function` (the rule counts inner functions toward the container), so `createParser` and `createExpressionChecker` carry standing warnings; clearing them means threading state through parameters. `bun run lint` and `bunx tsc --noEmit` gate changes.

## Potential Problems

- Checker coverage is partial: escape checking runs only at `let` initialization; the shape check runs before statement checking, masking inner defects; only the first defect is reported.
- The duplicate-binding message misattributes runtime-provided bindings: `let process = 1` reports `process` declared twice.
- The `{ a: 1 }` test only asserts the old block heuristic's message is absent; it should pin the real parse error.
- The `Error` interface shadows JavaScript's global; `runtime/executor.ts` needs a type-import alias for `instanceof Error`.
- Robustness boundaries are uneven: `emitProgram` can throw across a module boundary, and deep nesting can overflow the stack in any stage; every boundary must convert that into `Err`.
- JavaScript semantics leak through unchecked positions: indexing past a value's end silently exits 0; `true`/`false` are expression-position literals but not keywords elsewhere.
- Struct name corners: names are program-wide (a struct declared in a block is visible everywhere; `fn` names are not), a struct may be named after a built-in type (`struct Int`), and a `__proto__` field emits as a prototype assignment, losing the field.
- Integer annotations reject untagged values: `a.x = a.x + 1` on a `mut` field fails — no temp-variable detour rescues it — as does `let x : I32 = arr[0]`; kinds must become visible through names.
- The struct walkers' `default` branches skip unknown expression kinds: a new kind silently escapes struct-name validation.
- Struct annotation failures say "initializes" even when the value is assigned, and write "a A" for a vowel-initial struct name.

## Security Concerns

- Trust boundary: Tuff source is untrusted input. It runs through `new Function` with full Bun/Node privileges — filesystem, network, and process access are all reachable, and member access or calls on host bindings (`args.constructor`, `process.exit.constructor`) reach arbitrary JS internals. This is arbitrary code execution by design of the current stub, not a finished security model.
- Required controls (all missing): sandboxed execution (worker thread or `vm` with no ambient globals), a capability-based host API where only explicitly injected bindings (`process` stub, `args`) are reachable, and resource limits (time, memory, output size).
- Untrusted source is also untrusted parser input: the lexer and parser must tolerate adversarial input (deep recursion, huge files) without crashing the host.
- No network or model-sourced input is accepted yet; if `executeTuff` ever receives model-generated source, treat it as adversarial at every stage, including prompt-injection-shaped comments or identifiers.

## Future Work

- Track reference types through every expression position so escape errors are caught wherever a reference flows, not only at `let` initialization.
- Report multiple diagnostics per program instead of failing on the first defect.
- Static types for program values, so non-integer values are rejected at compile time rather than as runtime type errors, and operator checks see each binding's kind through its name or a struct field's declared type.
- Admit struct names as array element and reference pointee types, so structs compose into collections and references.
- Assignable places beyond a `let mut` variable's direct fields — through mutable references (`(*r).x = v`) and nested paths (`o.i.v = v`) — so mutability reaches every place a struct can be held.
- Rename `Error` to `TuffError` and make `kind` a union with sub-kinds (`parse`, `name`, `escape`, `type`) so callers can branch on defect class.
- Sandboxed execution with capability injection, per the Security Concerns section.
- A CLI entry point mapping `Err` to a nonzero exit plus printed diagnostics.
- A `test` script running `bun test`.

## Performance

- `new Function` compiles per call; if the API grows to run many programs, cache compiled modules keyed by source text.
- Lexer, parser, checker, and emitter should be linear in source size; deep nesting risks stack overflow, so prefer an explicit work stack over deep recursion where depth is unbounded.