# Tuff Architecture

Target architecture for Tuff, a small interpreter written in TypeScript and run with Bun. This document describes where the project is heading, not its current state.

## Definitions

- **Source**: Tuff program text, always an untrusted string.
- **Group**: a parenthesized `( ... )` or braced `{ ... }` sub-expression. Each opener closes only with its matching closer, and a mismatched closer is an error.
- **Interpreter**: the pure function from source to an outcome. It performs no I/O.
- **Outcome**: a `Result` whose success value is an exit code and whose failure value is a structured error.
- **Exit code**: a safe integer (`Number.isSafeInteger`) result of a program. Negative values are allowed. Mapping to the operating system's status range is the CLI's job, not the interpreter's.
- **Structured error**: a discriminated union with a `kind` tag, a source `position`, a `message` that says what failed and why, and a `fix` that says how the source can be changed to resolve it.
- **Invariant**: the interpreter never throws. Every failure is a returned `Err`.
- **Invariant**: every structured error has all four parts (kind, position, message, fix), and its message names the context, such as the offending token or operands.
- **Invariant**: an exit code is never `NaN`, infinite, or unsafe. Arithmetic that leaves the safe-integer range returns `Err` with kind `overflow`.
- **Invariant**: the core has no dependency on Bun, the filesystem, or the process environment.

## Structure

The layers form a strict, acyclic dependency direction:

- `core/`: types (`Result`, error union) and the pure constructors that build them. Imports nothing from the project.
- `lexer/`: turns source text into tokens. Depends on `core/`. A parser that builds an AST is not written yet.
- `evaluator/`: evaluates tokens to an exit code. Depends on `core/` and the lexer's token types.
- `interpreter.ts`: composes lexer and evaluator into `interpretTuff(source: string): Result<number, TuffError>`, where the success value is an exit code.
- `index.ts`: package entry point that re-exports the interpreter. No CLI exists yet; a future `cli/` would map results to process exit codes and stderr output.

Tests live beside the module they cover, for example `interpreter.test.ts`. Each file stays small. ESLint warns on file and function size; directory size is not yet enforced.

## Potential Problems

- Integer literals and arithmetic outside the safe integer range return `overflow`, but the evaluator still uses JavaScript numbers, so the result is exact only within 2^53.
- No architecture-level tests exist for the dependency direction. Circular imports can appear unnoticed as the project grows.
- The evaluator's `term` and `expression` call each other recursively, and `operand` receives the expression parser as a parameter. Group nesting, counting parentheses and braces together, is capped at 1,000 levels, so deeper input returns an `Err` instead of exhausting the stack.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: a future evaluator must bound loop iterations, recursion depth, and memory. Missing: none are implemented yet.
- **Data exposure**: error messages must not echo unbounded source or environment values. Missing: message length is not capped.
- **State changes**: the interpreter must not perform I/O. Any future effect (file write, network call) must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace the direct tokenizer-and-evaluator with a parser that produces an AST.
- Replace the recursive expression parsing with an explicit-stack or precedence-climbing loop, so the nesting cap is no longer needed.
- Give grouping a single token kind that records its opener and closer, so each grouping rule is written once.
- Add a `cli/` layer that owns process arguments, stdin and stdout, and process exit codes. The library keeps no process access.
- Add a dependency-direction check so the layer rules above are verified automatically.
- Enforce the directory limit (at most 10 files and 10 subdirectories per folder) in the lint configuration.
- Make integer division exact for every safe integer, using a method that does not depend on floating-point rounding.

## Performance

- Parsing: a naive recursive-descent parser can overflow the stack on deeply nested input. Prefer an iterative approach or a depth limit.
- Evaluation: unbounded loops in Tuff programs can run indefinitely. An iteration budget is needed.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
