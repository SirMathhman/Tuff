# Tuff Architecture

Target architecture for Tuff, a small interpreter written in TypeScript and run with Bun. This document describes where the project is heading, not its current state.

## Definitions

### Terms

- **Source**: Tuff program text, always an untrusted string.
- **Group**: a parenthesized `( ... )` expression, or a braced `{ ... }` block.
- **Statement**: either a `let` declaration, which binds a name, or an assignment `name = ...;`, which changes a `let mut` binding.
- **Block**: a braced group holding zero or more statements followed by one final expression, which gives the block its value.
- **Program**: the whole source. It has the shape of a block without braces: zero or more statements, then a final expression that gives the program its value.
- **Scope**: the bindings declared by one block. A nested block sees the names of enclosing blocks and may shadow them. An assignment updates the innermost binding of its name.
- **Interpreter**: the pure function from source to an outcome. It performs no I/O.
- **Outcome**: a `Result` whose success value is an exit code and whose failure value is a structured error.
- **Exit code**: a safe integer (`Number.isSafeInteger`) result of a program. Negative values are allowed. Mapping to the operating system's status range is the CLI's job, not the interpreter's.
- **Structured error**: a discriminated union with a `kind` tag, a source `position`, a `message` that says what failed and why, and a `fix` that says how the source can be changed to resolve it.

### Invariants

- The interpreter never throws. Every failure is a returned `Err`.
- Every structured error has all four parts (kind, position, message, fix), and its message names the context, such as the offending token or operands.
- An exit code is never `NaN`, infinite, or unsafe. Arithmetic that leaves the safe-integer range returns `Err` with kind `overflow`.
- Each group opener closes only with its matching closer. A mismatched closer is an error.
- A name is bound once per block and must be declared before it is used. Only a `let mut` binding can be assigned with `name = ...;`. Assigning to a plain `let` name, or to an undeclared name, is an error.
- A block or the whole program is zero or more statements followed by a final expression. A body without a final expression is an error.
- The core has no dependency on Bun, the filesystem, or the process environment.

## Structure

The layers form a strict, acyclic dependency direction:

- `core/`: types (`Result`, error union) and the pure constructors that build them. Imports nothing from the project.
- `lexer/`: turns source text into tokens, including names, `let`, `mut`, `=` and `;`. Depends on `core/`. A parser that builds an AST is not written yet.
- `evaluator/`: evaluates tokens to an exit code in a single pass, tracking a stack of block scopes as it goes. `evaluate.ts` parses expressions, `block.ts` parses blocks and the program as statements (`let` declarations and assignments), and `cursor.ts` holds the shared read position, scopes, and bindings. `block.ts` receives the expression parser as a parameter, so the files stay acyclic. Depends on `core/` and the lexer's token types. There is no AST.
- `interpreter.ts`: composes lexer and evaluator into `interpretTuff(source: string): Result<number, TuffError>`, where the success value is an exit code.
- `index.ts`: package entry point that re-exports the interpreter. No CLI exists yet; a future `cli/` would map results to process exit codes and stderr output.

Tests live beside the module they cover, such as `lexer/tokenize.test.ts`. Interpreter-level tests belong in `interpreter.test.ts`, not the root `index.test.ts`. Each file stays small. ESLint warns on file and function size; directory size is not yet enforced.

## Potential Problems

- Integer literals and arithmetic outside the safe integer range return `overflow`, but the evaluator still uses JavaScript numbers, so the result is exact only within 2^53.
- No architecture-level tests exist for the dependency direction. Circular imports can appear unnoticed as the project grows.
- Expression parsing in `evaluator/evaluate.ts` and block parsing in `evaluator/block.ts` call each other recursively. Group nesting, counting parentheses and braces together, is capped at 1,000 levels, so deeper input returns an `Err` instead of exhausting the stack.
- Names have no length limit, and error messages echo them, so one long name can produce a long message.
- A block's scope is not popped when its parse fails. The failure ends the whole parse, so this is harmless today, but it must be fixed before any error recovery is added.
- Evaluation happens while parsing, so an assignment takes effect as soon as it is read. Once conditionals or loops exist, an assignment in a branch that is not taken would still run. The AST work in Future Work must land before control flow.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: a future evaluator must bound loop iterations, recursion depth, and memory. Missing: no loop exists yet, and declarations are bounded only by source length.
- **Data exposure**: error messages must not echo unbounded source or environment values. Missing: message length is not capped, and echoed names are not truncated.
- **State changes**: the interpreter must not perform I/O. Any future effect (file write, network call) must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace the direct tokenizer-and-evaluator with a parser that produces an AST.
- Replace the recursive expression parsing with an explicit-stack or precedence-climbing loop, so the nesting cap is no longer needed.
- Give grouping a single token kind that records its opener and closer, so each grouping rule is written once.
- Add a `cli/` layer that owns process arguments, stdin and stdout, and process exit codes. The library keeps no process access.
- Add a dependency-direction check so the layer rules above are verified automatically.
- Enforce the directory limit (at most 10 files and 10 subdirectories per folder) with a check outside ESLint, since ESLint has no directory rule.
- Make integer division exact for every safe integer, using a method that does not depend on floating-point rounding.

## Performance

- Parsing: a naive recursive-descent parser can overflow the stack on deeply nested input. Prefer an iterative approach or a depth limit.
- Evaluation: unbounded loops in Tuff programs can run indefinitely. An iteration budget is needed.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
