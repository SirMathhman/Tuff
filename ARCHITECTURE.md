# Tuff Architecture

Target architecture for Tuff, a small interpreter written in TypeScript and run with Bun. This document describes where the project is heading, not its current state.

## Definitions

### Terms

- **Source**: Tuff program text, always an untrusted string.
- **Group**: a parenthesized `( ... )` expression, or a braced `{ ... }` block.
- **Statement**: a `let` declaration, an assignment `name = ...;` to a `let mut` binding, or an assignment `*name = ...;` through a `&mut` reference.
- **Body**: zero or more statements followed by one final expression, which gives the body its value. A block is a body in braces. The program is a body without braces.
- **Scope**: the bindings declared by one body. A nested body sees enclosing names and may shadow them. An assignment updates the innermost binding of its name.
- **Reference**: a value that aliases another binding, made by `&name` (shared) or `&mut name` (mutable, which requires a `let mut` target). It points at the binding itself, not a copy, so later changes to that binding are visible through the reference.
- **Dereference**: `*name` reads the value that a reference points at. A reference is never a number, so it cannot be used as one without `*`.
- **Interpreter**: the pure function from source to an outcome: an exit code on success, or a structured error on failure. It performs no I/O.
- **Exit code**: a safe integer (`Number.isSafeInteger`). Negative values are allowed. Mapping to the operating system's status range is the CLI's job.
- **Structured error**: a discriminated union with a `kind` tag, a source `position`, a `message` that says what failed and why, and a `fix` that the source can take to resolve it.

### Invariants

- The interpreter never throws. Every failure is a returned `Err`.
- Every structured error has all four parts (kind, position, message, fix). Its message names the offending token or operands, and its fix is a change the source can actually make.
- An exit code is never `NaN`, infinite, or unsafe. Arithmetic that leaves the safe-integer range returns `Err` with kind `overflow`.
- Each group opener closes only with its matching closer. A mismatched closer is an error.
- A name is bound once per body and must be declared before use. Only a `let mut` binding can be assigned with `name = ...;`, and a name holding a reference is never replaced by a number that way.
- A body is zero or more statements followed by a final expression. A body without one is an error.
- A reference names a declared binding in the same or an enclosing body, so it never outlives its target. `&` and `&mut` take a declared name only.
- `*` reads exactly one level. A reference to a reference cannot be read as a number. `*name = ...;` is valid only when `name` holds a `&mut` reference.
- The core has no dependency on Bun, the filesystem, or the process environment.

## Structure

The layers form a strict, acyclic dependency direction:

- `core/`: types (`Result`, error union) and the pure constructors that build them. Imports nothing from the project.
- `lexer/`: turns source text into tokens, including names, `let`, `mut`, `=`, `;`, `&` and `*`. Depends on `core/`. A parser that builds an AST is not written yet.
- `evaluator/`: evaluates tokens to an exit code in a single pass, tracking a stack of scopes. `evaluate.ts` parses expressions. `block.ts` parses bodies as statements. `reference.ts` owns `&`, `&mut`, `*name` reads and `*name = ...;` writes, and is the only module that follows a reference. `cursor.ts` holds the read position, scopes, bindings, and the `Value` type, which is a number or a `Reference`. `reference.ts` imports only `cursor.ts` and `core/`. `block.ts` and `evaluate.ts` receive the expression parser as a parameter, so the files stay acyclic. There is no AST.
- `interpreter.ts`: composes lexer and evaluator into `interpretTuff(source: string): Result<number, TuffError>`, where the success value is an exit code.
- `index.ts`: package entry point that re-exports the interpreter. A future `cli/` would map results to process exit codes and stderr output.

Tests live beside the module they cover, such as `lexer/tokenize.test.ts`. Interpreter-level tests belong in `interpreter.test.ts`, not the root `index.test.ts`. Each file stays under 300 lines and each function under 50 lines, enforced by ESLint. Each folder holds at most 10 files and 10 subdirectories.

## Potential Problems

- Integer literals and arithmetic outside the safe integer range return `overflow`, but the evaluator still uses JavaScript numbers, so the result is exact only within 2^53.
- No architecture-level tests exist for the dependency direction. Circular imports can appear unnoticed as the project grows.
- Expression parsing in `evaluator/evaluate.ts` and block parsing in `evaluator/block.ts` call each other recursively. Group nesting, counting parentheses and braces together, is capped at 1,000 levels, so deeper input returns an `Err` instead of exhausting the stack.
- Names have no length limit, and error messages echo them, so one long name can produce a long message.
- A block's scope is not popped when its parse fails. The failure ends the whole parse, so this is harmless today, but it must be fixed before any error recovery is added.
- Evaluation happens while parsing, so an assignment takes effect as soon as it is read. Once conditionals or loops exist, an assignment in a branch that is not taken would still run. The AST work in Future Work must land before control flow.
- Aliasing is unchecked: several `&mut` references to one binding may coexist, and a plain assignment changes a value under any live reference.
- Reference checks can drift apart when reads and writes are validated in different modules. Both must share one resolution path in `reference.ts`.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: a future evaluator must bound loop iterations, recursion depth, and memory. Missing: no loop exists yet, and declarations are bounded only by source length.
- **Data exposure**: error messages must not echo unbounded source or environment values. Missing: message length is not capped, and echoed names are not truncated.
- **State changes**: the interpreter must not perform I/O. Any future effect (file write, network call) must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace the direct tokenizer-and-evaluator with a parser that produces an AST, and check reference use in a pass before evaluation.
- Replace the recursive expression parsing with an explicit-stack or precedence-climbing loop, so the nesting cap is no longer needed.
- Give grouping a single token kind that records its opener and closer, so each grouping rule is written once.
- Decide whether aliasing needs rules, such as one `&mut` per binding at a time, and add them if so.
- Add a `cli/` layer that owns process arguments, stdin and stdout, and process exit codes. The library keeps no process access.
- Add a dependency-direction check so the layer rules above are verified automatically.
- Enforce the directory limit with a check outside ESLint, since ESLint has no directory rule.
- Make integer division exact for every safe integer, using a method that does not depend on floating-point rounding.

## Performance

- Parsing: a naive recursive-descent parser can overflow the stack on deeply nested input. Prefer an iterative approach or a depth limit.
- Evaluation: unbounded loops in Tuff programs can run indefinitely. An iteration budget is needed.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
