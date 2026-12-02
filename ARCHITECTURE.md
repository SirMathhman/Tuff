# Tuff Architecture

Target architecture for Tuff, a small interpreter written in TypeScript and run with Bun. This document describes where the project is heading, not its current state.

## Definitions

### Values

- **Number**: an integer literal or an arithmetic result, held as a safe integer.
- **Boolean**: `true` or `false`. A separate type: it never converts to a number, and a number never converts to a boolean.
- **Scalar**: a number or a boolean. Expressions produce scalars.
- **Reference**: a value that aliases another binding, made by `&name` (shared) or `&mut name` (mutable, which requires a `let mut` target). It points at the binding itself, not a copy.
- **Value**: a scalar or a reference. A binding holds a value.
- **Dereference**: `*name` reads the scalar that a reference points at. A reference is never a scalar, so it cannot be used as one without `*`.
- **Exit code**: a safe integer, negative values included. A program whose result is a boolean exits with 1 for `true` and 0 for `false`. Mapping to the operating system's status range is the CLI's job.

### Statements and scopes

- **Group**: a parenthesized `( ... )` expression, or a braced `{ ... }` block.
- **Statement**: a `let` declaration, an assignment `name = ...;` to a `let mut` binding, or an assignment `*name = ...;` through a `&mut` reference.
- **Body**: zero or more statements followed by one final expression, which gives the body its value. A block is a body in braces. The program is a body without braces.
- **Scope**: the bindings declared by one body. A nested body sees enclosing names and may shadow them. An assignment updates the innermost binding of its name.

### Operators

- **Precedence chain**: from loosest to tightest, `||`, `&&`, one comparison, `+ -`, `* /`, then operands. Operands are literals, names, `!`, `*name`, and groups. Each level is one function.
- **Comparison**: `== != < <= > >=`. Ordering requires numbers. Equality requires both sides to have the same type. A comparison cannot be chained, so `1 < 2 < 3` is an error.
- **Logic**: `&&`, `||`, and prefix `!` require booleans. Both sides of `&&` and `||` are always evaluated, so an error on either side is reported.
- **Arithmetic**: `+ - * /` require numbers. Division truncates toward zero.

## Invariants

### Typing

- A binding's type is the type of its declaration, and it never changes. An assignment, or `*name = ...;`, must supply a value of that type.
- Arithmetic and ordering take numbers. `&&`, `||` and `!` take booleans. Equality takes two values of the same type.
- A reference is never a scalar. `*` reads exactly one level, so a reference to a reference cannot be read as a scalar.

### References and bodies

- A name is bound once per body and must be declared before use. Only a `let mut` binding can be assigned with `name = ...;`, and a name holding a reference is never replaced by a scalar that way.
- A body is zero or more statements followed by a final expression. A body without one is an error.
- A reference names a declared binding in the same or an enclosing body, so it never outlives its target. `&` and `&mut` take a declared name only.
- `*name = ...;` is valid only when `name` holds a `&mut` reference to a binding that holds a scalar.

### Failure

- The interpreter never throws. Every failure is a returned `Err`.
- Every structured error has a kind, a source position, a message that names the offending token or operands, and a fix the source can make.
- An exit code is never `NaN`, infinite, or unsafe. Arithmetic that leaves the safe-integer range returns `Err` with kind `overflow`.
- Each group opener closes only with its matching closer. A mismatched closer is an error.

### Boundaries

- The core has no dependency on Bun, the filesystem, or the process environment.

## Structure

The layers form a strict, acyclic dependency direction:

- `core/`: `Result`, the structured error union, and the constructors that build them. Imports nothing from the project.
- `lexer/`: turns source text into tokens. Depends on `core/`. No AST is written yet.
- `evaluator/`: evaluates tokens to an exit code in a single pass with a stack of scopes. `cursor.ts` holds the scalar and value types, the read position, scopes, lookup, and the expression parser type. `evaluate.ts` holds the precedence chain and the operands. `block.ts` parses bodies. `statement.ts` parses declarations and assignments. `reference.ts` is the only module that follows a reference. `block.ts` and `statement.ts` never import `evaluate.ts`: the expression parser is passed in as a function type, which is the only way the two recurse.
- `interpreter.ts`: composes lexer and evaluator into `interpretTuff(source: string): Result<number, TuffError>`.
- `index.ts`: package entry point that re-exports the interpreter. A future `cli/` maps results to process exit codes and stderr output.

Tests live beside the module they cover. Interpreter-level tests belong in `interpreter.test.ts`. Each file stays under 300 lines and each function under 50 lines, enforced by ESLint. Each folder holds at most 10 files and 10 subdirectories.

## Potential Problems

- Integer literals and arithmetic are exact only within 2^53, because the evaluator uses JavaScript numbers.
- No architecture-level tests exist for the dependency direction. Circular imports can appear unnoticed as the project grows.
- Expression and block parsing recurse through a passed-in function. Group nesting is capped at 1,000 levels, so deeper input returns an `Err` instead of exhausting the stack.
- A block's scope is not popped when its parse fails. The failure ends the whole parse, so this is harmless today, but it must be fixed before any error recovery is added.
- Evaluation happens while parsing, so an assignment takes effect as soon as it is read. Once conditionals or loops exist, an assignment in a branch that is not taken would still run. The AST work in Future Work must land before control flow.
- Aliasing is unchecked: several `&mut` references to one binding may coexist, and a plain assignment changes a value under any live reference.
- Both operands of `&&` and `||` are always evaluated. This is safe only while expressions have no side effects, so it must be revisited before any expression can assign or call.
- Descriptions of a token found where a name was expected come from a fixed list. A new token kind falls into a generic phrase, which misleads the reader.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: a future evaluator must bound loop iterations, recursion depth, and memory. Missing: no loop exists yet, and declarations are bounded only by source length.
- **Data exposure**: error messages must not echo unbounded source or environment values. Missing: names are not length-limited, and echoed names are not truncated.
- **State changes**: the interpreter must not perform I/O. Any future effect, such as a file write or network call, must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace the direct tokenizer-and-evaluator with a parser that produces an AST, and check reference use in a pass before evaluation.
- Replace the recursive expression parsing with precedence climbing, so the nesting cap is no longer needed.
- Give grouping a single token kind that records its opener and closer, so each grouping rule is written once.
- Decide whether aliasing needs rules, such as one `&mut` per binding at a time, and add them if so.
- Describe every token kind when it is found where a name is expected, so no message falls back to a generic phrase.
- Add a `cli/` layer that owns process arguments, stdin and stdout, and process exit codes. The library keeps no process access.
- Add a dependency-direction check so the layer rules above are verified automatically, and enforce the directory limit in the same check, since ESLint has no directory rule.
- Make integer division exact for every safe integer, using a method that does not depend on floating-point rounding.

## Performance

- Parsing: a recursive-descent parser can overflow the stack on deeply nested input. Keep the depth limit until the parser is iterative.
- Evaluation: unbounded loops in Tuff programs can run indefinitely. An iteration budget is needed.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
