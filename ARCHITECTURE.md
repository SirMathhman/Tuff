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

### Statements

- **Group**: a parenthesized `( ... )` expression, or a braced `{ ... }` block used as an expression.
- **Statement**: a `let` declaration, an assignment `name = ...;` or `name += ...;` to a `let mut` binding, an assignment `*name = ...;` through a `&mut` reference, a block statement, or an if statement.
- **Block statement**: a braced `{ ... }` at statement position that holds only statements. It runs in its own scope and produces no value. Its closing brace comes right after a `;`, or after a nested block statement that ends the same way.
- **If statement**: `if (cond) { ... } else { ... }` at statement position whose two branches are both block statements. It runs one branch and produces no value. An `if` without `else`, or with an expression branch, is an expression instead.

### Scopes

- **Body**: zero or more statements followed by one final expression, which gives the body its value. A block expression is a body in braces. The program is a body without braces.
- **Scope**: the bindings declared by one body. A nested body sees enclosing names and may shadow them. An assignment updates the innermost binding of its name.
- **AST**: the tree of typed expressions, statements and bodies that parsing produces. Evaluation reads the AST, never tokens.

### Operators

- **Precedence chain**: from loosest to tightest, `||`, `&&`, one comparison, `+ -`, `* /`, then operands. Operands are literals, names, `!`, `*name`, and groups. Each level is one function.
- **Comparison**: `== != < <= > >=`. Ordering requires numbers. Equality requires both sides to have the same type. A comparison cannot be chained, so `1 < 2 < 3` is an error.
- **Logic**: `&&`, `||`, and prefix `!` require booleans. Both sides of `&&` and `||` are always evaluated, so an error on either side is reported.
- **Arithmetic**: `+ - * /` require numbers. Division truncates toward zero.
- **Compound assignment**: `name += value;` on a `let mut` number means `name = name + value;`, so both the name and the value must be numbers. A boolean name is an error. It is the only compound operator so far.

## Invariants

### Pipeline

- Source is tokenized, parsed into an AST with every type and name checked, and only then evaluated. Evaluation never sees tokens.
- An untaken `if` branch is still parsed and checked. Only its evaluation is skipped.
- Name and reference checks during evaluation are defensive fallbacks. Reaching one means the parser has a bug, not that the user wrote bad source.

### Typing

- A binding's type is the type of its declaration, and it never changes. An assignment, or `*name = ...;`, must supply a value of that type.
- Arithmetic and ordering take numbers. `&&`, `||` and `!` take booleans. Equality takes two values of the same type.
- A reference is never a scalar. `*` reads exactly one level, so a reference to a reference cannot be read as a scalar.

### References and bodies

- A name is bound once per body and must be declared before use. Only a `let mut` binding can be assigned with `name = ...;` or `name += ...;`, and a name holding a reference is never replaced by a scalar that way.
- A body is zero or more statements followed by a final expression. A body without one is an error.
- A block statement has no final expression, so an expression inside it is an error. A brace at statement position that does not end with `;` is a block expression instead.
- A block statement opens its own scope, which is popped when the block ends. Its declarations are not visible after it.
- The statement-or-expression decision for a block looks only at the tokens before its matching closing brace. For an if, it looks only at the if's own branches, never at tokens after the last branch.
- An if statement needs both branches to be block statements. A mix of a block statement and an expression is an error, never an expression.
- A reference names a declared binding in the same or an enclosing body, so it never outlives its target. `&` and `&mut` take a declared name only.
- `*name = ...;` is valid only when `name` holds a `&mut` reference to a binding that holds a scalar.

### Failure

- The interpreter never throws. Every failure is a returned `Err`.
- Every structured error has four fields: `message` (what failed), `context` (the token, name or operands at the position), `why` (why it occurred), and `fix` (how the source can be corrected).
- An exit code is never `NaN`, infinite, or unsafe. Arithmetic that leaves the safe-integer range returns `Err` with kind `overflow`.
- Each group opener closes only with its matching closer. A mismatched closer is an error.

### Boundaries

- The core has no dependency on Bun, the filesystem, or the process environment.
- Each layer imports only from the layers listed under Structure. No file imports from a layer that depends on it.

## Structure

The layers form one acyclic dependency direction, from the bottom up:

- `core/`: `Result`, the structured error union, and its constructors. Imports nothing from the project.
- `lexer/`: turns source text into tokens. Imports `core/`.
- `evaluator/ast/`: the node types shared by parsing and evaluation. Imports `lexer/` types only.
- `evaluator/parse/`: turns tokens into a checked AST, one module per grammar level. Imports `lexer/`, `evaluator/ast/` and `core/`.
- `evaluator/eval/`: turns an AST into a scalar, with the runtime environment and operators. Imports `evaluator/ast/` and `core/`. Never imports `evaluator/parse/`.
- `interpreter.ts`: composes the stages. `index.ts` re-exports it. A future `cli/` maps results to exit codes and stderr; the library never touches process state.

Brace and if-shape lookahead, which decides statement roles before parsing, lives in `evaluator/parse/lookahead/shape.ts`, so `statement.ts` and `conditional.ts` share it without importing each other. Only `evaluator/parse/` recurses across files, and only through an expression parser passed in as a function, so no file cycle exists. Each file stays under 300 lines and each function under 50 lines. Each folder holds at most 10 files and 10 subdirectories.

## Potential Problems

- Integer literals and arithmetic are exact only within 2^53, because the evaluator uses JavaScript numbers.
- The layer rules live in `architecture.test.ts`. A new layer or import rule must be added there, or it goes unchecked.
- Expression and block parsing recurse. Nesting is capped at 1,000 levels, so deeper input returns an `Err` instead of exhausting the stack.
- A block's scope is not popped when its parse fails. Harmless today, since the parse ends, but fix it before adding error recovery.
- Aliasing is unchecked: several `&mut` references to one binding may coexist, and a plain assignment changes a value under any live reference.
- Both operands of `&&` and `||` are always evaluated, which is safe only while expressions have no side effects.
- Evaluation's defensive checks report a parser bug as a user-facing invalid-source error, which misleads the reader.
- A block's or if's statement role depends on a token before its closing brace, and for an if on both branches, so a stray `;` silently changes meaning. Each decision rescans matching braces at every statement start. Precompute them once per parse.
- Evaluation's scope push and pop skip the pop when a statement fails. Harmless while errors end evaluation, but it blocks error recovery.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: a future evaluator must bound loop iterations, recursion depth, and memory. Missing: no loop exists yet, and declarations are bounded only by source length.
- **Data exposure**: error messages must not echo unbounded source or environment values. Missing: names are not length-limited, and echoed names are not truncated.
- **State changes**: the interpreter must not perform I/O. Any future effect, such as a file write or network call, must go through an explicit capability passed in by the CLI, never a global. Missing: no capability model exists.
- **Prompt injection**: if a model generates Tuff source, the source is data to be parsed, never instructions to the CLI. Missing: no such path exists yet, and the boundary must be documented when it does.

## Future Work

- Replace the recursive expression parsing with precedence climbing, so the nesting cap is no longer needed.
- Give grouping a single token kind that records its opener and closer, so each grouping rule is written once.
- Accept `else if` chains as nested if statements at statement position, so their classification and errors match the source.
- Parse bodies, program and block statements through one shared body parser, and run block and body scopes through one evaluator helper.
- Decide whether aliasing needs rules, such as one `&mut` per binding at a time, and add them if so.
- Add `-=`, `*=` and `/=`, and `*name += value;` through a `&mut` reference, each with the number-only check that `+=` uses.
- Add a `cli/` layer that owns process arguments, stdin and stdout, and process exit codes. The library keeps no process access.
- Make integer division exact for every safe integer: compute the remainder first, then divide it out, so no rounding happens.

## Performance

- Parsing: a recursive-descent parser can overflow the stack on deeply nested input. Keep the depth limit until the parser is iterative.
- Evaluation: unbounded loops in Tuff programs can run indefinitely. An iteration budget is needed.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
