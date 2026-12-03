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
- **Statement**: a `let` declaration, an assignment `name = ...;` or `name += ...;` to a `let mut` binding, an assignment `*name = ...;` through a `&mut` reference, a block statement, an if statement, or a while statement.
- **Block statement**: a braced `{ ... }` at statement position that holds only statements. It runs in its own scope and produces no value. Its closing brace comes right after a `;`, or after a nested block statement that ends the same way.
- **If statement**: `if (cond) { ... } else { ... }` at statement position whose two branches are both block statements. It runs one branch and produces no value. An `if` without `else`, or with an expression branch, is an expression instead.
- **While statement**: `while (cond) { ... }` at statement position. The condition must be a boolean, checked before each run of the block, which is a block statement. The loop runs until the condition is false or the run-wide iteration budget is spent. It produces no value and is never an expression.

### Scopes

- **Body**: zero or more statements followed by one final expression, which gives the body its value. A block expression is a body in braces. The program is a body without braces.
- **Scope**: the bindings declared by one body. A nested body sees enclosing names and may shadow them. An assignment updates the innermost binding of its name.
- **AST**: the tree of expressions, statements and bodies that parsing produces. Validation computes types over it without changing it, and evaluation reads the AST, never tokens.

### Operators

- **Precedence chain**: from loosest to tightest, `||`, `&&`, one comparison, `+ -`, `* /`, then operands. Operands are literals, names, `!`, `*name`, groups, and the `if` and `match` expressions. Each level is one function.
- **Comparison**: `== != < <= > >=`. Ordering requires numbers. Equality requires both sides to have the same type. A comparison cannot be chained, so `1 < 2 < 3` is an error.
- **Logic**: `&&`, `||`, and prefix `!` require booleans. Both sides of `&&` and `||` are always evaluated, so an error on either side is reported.
- **Arithmetic**: `+ - * /` require numbers. Division truncates toward zero. A divisor that is the literal `0` is rejected before evaluation. Any other zero divisor is a run-time error.
- **Compound assignment**: `name += value;` on a `let mut` number means `name = name + value;`, so both the name and the value must be numbers. A boolean name is an error. It is the only compound operator so far.

### Matches

- **Match**: `match (value) { case pattern => body; ... }`, an expression whose value is the body of the first case whose pattern equals the value, or of the `_` case. The value is a scalar, and only the chosen body is evaluated. A match is never a statement, so `match (...) { ... };` at statement position is an error.
- **Pattern**: a literal of the value's own type, or `_`, which matches any value.
- **Coverage**: a match is valid only when it has a `_` case, or when a boolean value has both a `true` case and a `false` case. Every case body must produce the same type.

## Invariants

### Pipeline

- Source is tokenized, parsed into a syntax-only AST, validated, and only then evaluated. Validation and evaluation never see tokens.
- The division check and every other pass that visits all expressions go through the one walk in `evaluator/ast/walk.ts`. The semantic checker keeps its own switch over node kinds, so a new kind is added to both.
- Validation runs two passes before evaluation: the semantic checks in source order, then the literal division check. The literal division check rejects a division by the literal `0` on every path, including an untaken `if` branch, an untaken `match` case, a `while` body that never runs, and an unreached block.
- Any other division by zero is lazy: it fails only when evaluation reaches it, so an untaken branch never fails for it.
- Name and reference checks during evaluation are defensive fallbacks. Reaching one returns an `internal` error, which means validation has a gap, not that the user wrote bad source.

### Typing

- Validation computes each expression's type in source order. The parser never assigns a type.
- A binding's type is the type of its declaration, and it never changes. An assignment, or `*name = ...;`, must supply a value of that type.
- Arithmetic and ordering take numbers. `&&`, `||` and `!` take booleans. Equality takes two values of the same type.
- A reference is never a scalar. `*` reads exactly one level, so a reference to a reference cannot be read as a scalar.
- A match's patterns have the scrutinee's type, and a pattern after `_`, or a repeated literal, is an error.

### References and bodies

- A name is bound once per body and must be declared before use. Only a `let mut` binding can be assigned with `name = ...;` or `name += ...;`, and a name holding a reference is never replaced by a scalar that way.
- A body is zero or more statements followed by a final expression. A body without one is an error.
- A block statement has no final expression, so an expression inside it is an error. A brace at statement position that does not end with `;` is a block expression instead.
- A block statement opens its own scope, which is popped when the block ends. Its declarations are not visible after it.
- A `while` at statement position is always a statement, so its braces never produce a value.
- The statement-or-expression decision for a block looks only at the tokens before its matching closing brace. For an if, it looks only at the if's own branches, never at tokens after the last branch.
- An if statement needs both branches to be block statements. A mix of a block statement and an expression is an error, never an expression.
- A reference names a declared binding in the same or an enclosing body, so it never outlives its target. `&` and `&mut` take a declared name only.
- `*name = ...;` is valid only when `name` holds a `&mut` reference to a binding that holds a scalar.

### Failure

- The interpreter never throws. Every failure is a returned `Err`.
- One iteration budget is shared by every loop in a run, so nested loops cannot multiply it. Exhausting it returns `Err`, and a loop never runs forever.
- Every structured error has four fields: `message` (what failed), `context` (the token, name or operands at the position), `why` (why it occurred), and `fix` (how the source can be corrected).
- An exit code is never `NaN`, infinite, or unsafe. Arithmetic that leaves the safe-integer range returns `Err` with kind `overflow`.
- Each group opener closes only with its matching closer. A mismatched closer is an error.

### Boundaries

- The core has no dependency on Bun, the filesystem, or the process environment.
- Each layer imports only from the layers listed under Structure. No file imports from a layer that depends on it.

## Structure

The layers form one acyclic dependency direction, from the bottom up:

- `core/`: `Result`, the structured error union, and its constructors. Imports nothing from the project.
- `lexer/`: turns source text into tokens. The token types live in `lexer/tokens.ts`, and `tokenize.ts` holds only the scanner. Imports `core/`.
- `evaluator/ast/`: the node types shared by parsing, validation and evaluation, and `walk.ts`, the one traversal. Imports `lexer/` types only.
- `evaluator/parse/`: turns tokens into an AST, checking only syntax and the shape rules that choose a node kind, one module per grammar level. Features with several files get a folder, such as `match/`. Imports `lexer/`, `evaluator/ast/` and `core/`.
- `evaluator/validate/`: checks a parsed AST before evaluation: names, mutability, references, types, match coverage and literal division by zero. Imports `evaluator/ast/` and `core/`. Never imports `evaluator/parse/` or `evaluator/eval/`.
- `evaluator/eval/`: turns a validated AST into a scalar, with the runtime environment, operators and the loop budget. `control.ts` holds the block, if and while runners and reaches the evaluators only through the `Steps` interface. Imports `evaluator/ast/` and `core/`. Never imports `evaluator/parse/` or `evaluator/validate/`.
- `interpreter.ts`: composes the stages in order: tokenize, parse, validate, evaluate. `index.ts` re-exports it. A future `cli/` maps results to exit codes and stderr; the library never touches process state.

Brace and if-shape lookahead lives in `evaluator/parse/lookahead/shape.ts`, so `statement.ts` and `conditional.ts` share it without importing each other. Cross-file recursion is avoided by passing functions in: the parser and `match/` receive the expression parser, the validator receives the expression checker, and `control.ts` receives the evaluators through `Steps`.

### Limits

Files stay under 300 lines, functions under 50, and folders hold at most 10 files and 10 subdirectories. ESLint enforces the line and function limits, and the structure check enforces the folder limits and import cycles.

### Tests

Tests sit beside the code they exercise, in the folder of the feature they cover, such as `evaluator/loop.test.ts`. `interpreter.test.ts` at the root holds end-to-end tests of the whole pipeline. When a test file nears 300 lines, its new tests go into a sibling file rather than growing it. The layer check covers source files only.

## Potential Problems

- Integer literals and arithmetic are exact only within 2^53, because the evaluator uses JavaScript numbers.
- New layers and import rules must be added to `architecture.test.ts`, or they go unchecked.
- Expression and block parsing recurse. Nesting is capped at 1,000 levels, so deeper input returns an `Err` instead of exhausting the stack.
- Aliasing is unchecked: several `&mut` references to one binding may coexist, and a plain assignment changes a value under any live reference.
- Both operands of `&&` and `||` are always evaluated, which is safe only while expressions have no side effects.
- A block's or if's statement role depends on a token before its closing brace, and for an if on both branches, so a stray `;` silently changes meaning. Each decision rescans matching braces at every statement start. Precompute them once per parse.
- Static errors (parse, semantic and literal division errors) win over run-time errors, even when a run-time error comes earlier in the source.
- The semantic checker and the division check each visit every node kind, so a new node kind must be handled in both places, or its divisions go unchecked. Division by zero is also checked at run time, so the two checks can disagree if constant folding runs before validation. Keep folding out of the parser.

## Security Concerns

- **Untrusted input**: source text may come from a file, a command argument, or later from a network client or model. Treat all of it as hostile.
- **Resource exhaustion**: one run-wide iteration budget bounds all loops, and recursion depth is capped by the parser's nesting limit. Missing: a bound on memory, since declarations are limited only by source length.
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
- Add `break` and `continue`, and decide whether `while` can also be an expression.
- Let the semantic checker take each node's children from `childExprs` in `walk.ts`, so each node kind's children are listed once.

## Performance

- Parsing: a recursive-descent parser can overflow the stack on deeply nested input. Keep the depth limit until the parser is iterative.
- Evaluation: one run-wide budget of 1,000,000 loop-body runs stops every while. The scope allocated for each iteration should be profiled before it is optimized.
- Validation: two linear passes over the AST before evaluation, the semantic checks and the division check. Keep each pass linear, and merge them only if a profiler shows the second pass costs time.
- Startup: Bun starts quickly, so the CLI is unlikely to be a bottleneck. Measure with a profiler before optimizing.
