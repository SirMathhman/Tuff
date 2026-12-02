# Tuff Architecture

Target architecture for Tuff, a small interpreter written in TypeScript and run with Bun. This document describes where the project is heading, not its current state.

## Definitions

- **Source**: Tuff program text, always an untrusted string.
- **Interpreter**: the pure function from source to an outcome. It performs no I/O.
- **Outcome**: a `Result` whose success value is an exit code in the range 0 to 255 and whose failure value is a structured error.
- **Exit code**: the value returned to the operating system. Values outside 0 to 255 are invalid, not wrapped.
- **Structured error**: a discriminated union with a `kind` tag, a source position, and a message. It answers what failed, where, why, and how to fix it.
- **Invariant**: the interpreter never throws. Every failure is a returned `Err`.
- **Invariant**: the core has no dependency on Bun, the filesystem, or the process environment.

## Structure

The layers form a strict, acyclic dependency direction:

- `core/`: types only (`Result`, error union, exit code). Imports nothing from the project.
- `lexer/` and `parser/`: turn source text into an AST. Depend on `core/`.
- `evaluator/`: evaluates an AST to an exit code. Depends on `core/` and the AST types.
- `interpreter.ts`: composes lexer, parser, and evaluator into `interpretTuff(source: string): Result<ExitCode, TuffError>`.
- `cli/` (entry point, `index.ts`): reads a file or argument, calls the interpreter, maps the result to a process exit code and stderr output.

Tests live beside the module they cover, for example `interpreter.test.ts`. Each file stays small. ESLint warns on file and function size; directory size is not yet enforced.

## Potential Problems

- `Number()` accepts very large integers. Values above 255 are rejected, but the check is a single comparison, not a full validation of the input.
- The entry point and the library share `index.ts`, so importing the interpreter pulls in CLI concerns.
- No architecture-level tests exist for the dependency direction. Circular imports can appear unnoticed as the project grows.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: a future evaluator must bound loop iterations, recursion depth, and memory. Missing: none are implemented yet.
- **Data exposure**: error messages must not echo unbounded source or environment values. Missing: message length is not capped.
- **State changes**: the interpreter must not perform I/O. Any future effect (file write, network call) must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace the digit-only check with a real lexer and parser that produce an AST.
- Split the entry point from the library so `interpreter.ts` has no process dependencies.
- Add a dependency-direction check so the layer rules above are verified automatically.

## Performance

- Parsing: a naive recursive-descent parser can overflow the stack on deeply nested input. Prefer an iterative approach or a depth limit.
- Evaluation: unbounded loops in Tuff programs can run indefinitely. An iteration budget is needed.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
