# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of lexing, parsing, and evaluating Tuff source to produce a result.
- **Token**: The lexical unit produced by the lexer (number literal, operator, delimiter). Tokens carry their source position.
- **AST node**: The syntactic structure produced by the parser. Nodes are plain data; they never contain evaluation logic.
- **Value**: The runtime representation of a Tuff value (currently integers; future types may include floats, strings, booleans, etc.).
- **Environment**: The runtime mapping from variable names to values. Environments form a chain (parent pointers) to model lexical scoping. Block evaluation creates a child environment; lookups walk the chain until a binding is found or the root is reached.
- **Statement**: A unit of execution inside a block or program — either a variable declaration (`let x = expr`) or a bare expression whose value becomes the enclosing scope's result.
- **Program**: The top-level sequence of statements produced by parsing. A program is evaluated in a root environment; its result is the value of its last statement.
- **Diagnostic**: A structured error that answers four questions: what went wrong, where it happened (source span), why it is an error, and how to fix it.
- **Grouping delimiter**: A matched pair of tokens — `(`…`)` or `{`…`}` — that wraps an expression and overrides precedence. Braces now carry semantic weight (blocks with statements); parentheses remain pure grouping.

### Invariants

- Execution never throws exceptions; all failures are returned as `Result` values containing diagnostics.
- Lexing, parsing, and evaluation are separate concerns with a strict one-way boundary: each stage consumes the previous stage's output type only.
- All public API functions return `Result` types, never raw values or thrown errors.
- Diagnostics always carry a source location once locations exist; no diagnostic may be emitted without one.
- The evaluator performs no syntax analysis and the parser performs no arithmetic; division/modulo semantics live exclusively in the evaluator.
- Variable bindings are lexically scoped: a block creates a child environment, and bindings made inside a block are invisible outside it. Top-level programs create a root environment whose bindings persist for the duration of program execution.
- No function pair may be mutually recursive across module boundaries; if two stages need each other, pass the dependency as a parameter.
- The evaluator must not contain mutual recursion between expression evaluation and statement dispatch; this constraint enables future file splitting.

## Structure

The codebase should follow a layered architecture with unidirectional dependencies:

```
src/
├── index.ts           # Public API entry point (re-exports)
├── depth.ts           # Shared recursion-depth budget used by parser and evaluator
├── parser/            # Lexing and parsing Tuff source into AST
│   ├── lexer.ts       # Tokenization (source -> tokens, with positions)
│   ├── parser.ts      # AST construction from tokens
│   └── ast.ts         # AST node type definitions
├── evaluator/         # AST evaluation to produce values
│   └── evaluator.ts   # Tree-walking evaluator (value types live in ast.ts until value.ts lands)
├── diagnostic/        # Error reporting infrastructure
│   └── diagnostic.ts  # Diagnostic types, constructors, formatting
└── result.ts          # Result monad implementation
```

### Dependency direction

- `index.ts` → `parser/`, `evaluator/`
- `evaluator/` → `parser/ast.ts`, `diagnostic/`, `result.ts`, `depth.ts`
- `parser/` → `diagnostic/`, `result.ts`, `depth.ts`
- No circular dependencies between layers. The evaluator imports `ProgramNode` from `parser/ast.ts` to evaluate top-level programs.

### Module responsibilities

- **Lexer**: Converts source text into a stream of tokens, recording each token's start/end position. Pure function, no side effects. Token recognition should be table-driven (a character → token-kind map) rather than a growing if/else chain, so adding delimiters or operators does not require editing control flow.
- **Parser**: Builds an AST from tokens. Produces parse diagnostics for syntax errors. Recursive-descent levels (expression, term, unary, primary) stay inside this module. The top-level `parse` function produces a `ProgramNode` containing a sequence of statements separated by semicolons.
- **Evaluator**: Walks the AST and computes values. Manages an `Environment` chain for variable bindings. Produces runtime diagnostics for semantic errors (e.g., division by zero, undefined variable). Program evaluation creates a root environment; block evaluation creates a child environment so that bindings are scoped to the block. The evaluator must avoid mutual recursion between `evaluate` and statement dispatch to enable future file splitting.
- **Diagnostic**: Defines structured error types with location information and a formatter.
- **Result**: Provides `Ok`/`Err` types for error handling without exceptions.

### Evaluation strategy

Evaluation is direct tree-walking over the AST. This is acceptable at current scale. The evaluator manages an `Environment` chain for variable bindings; program evaluation creates a root environment, and block evaluation creates child environments to enforce lexical scoping. If performance ever matters, the AST is the stable seam: a compiler/bytecode backend can replace `evaluator/` without touching `parser/`.

### Tooling

- **Tests**: `bun test`; unit tests live alongside the public API (`index.test.ts`) and should grow per-module as the codebase splits.
- **Typecheck**: `tsc --noEmit` must pass with no errors.
- **Lint**: ESLint (`eslint.config.mjs`) with `@eslint/js` recommended and `typescript-eslint` recommended rules; `npm run lint` must pass with zero warnings. Lint configuration should additionally enforce size limits (see Future Work) so structural regressions are caught automatically.
- **Format**: Prettier owns all formatting (`format` / `format:check` scripts); ESLint must never emit formatting rules. The two tools are integrated via `eslint-config-prettier` (disables ESLint rules that could conflict with Prettier), and a single aggregate check script gates lint, format, typecheck, and tests together.

## Potential Problems

1. **Diagnostics lack structure** (score: 8): Diagnostics are currently `{ message: string }` with no source span, error code, or fix suggestion. They do not yet answer "where" or "how to fix". Structured diagnostics should land before user-facing tooling exists. New diagnostics introduced with variable declarations (undefined variable, expected identifier after `let`, expected `=`) compound this problem — some lack positions entirely, others report the wrong position.

2. **Integer-only limitation** (score: 5): The implementation handles integer arithmetic only. Supporting floats, strings, and other types will require extending both the parser and evaluator, plus a decision on numeric overflow behavior (JS numbers silently lose precision beyond 2^53; BigInt may be preferable).

3. **Depth budgets are shared but not wired end-to-end** (score: 7): `src/depth.ts` provides a single `MAX_DEPTH` budget, but `executeTuff` never threads one budget through the pipeline — the parser creates its own and the evaluator creates another, so total stack usage can reach roughly twice the intended limit. Additionally, `parseBlock` does not consume depth budget itself; deeply nested blocks rely solely on `parsePrimary`'s per-brace guard. Any future primary-level recursion (e.g., function-call arguments) must consume budget explicitly or it will be unguarded.

4. **Diagnostics report raw character offsets, not spans** (score: 8): Tokens carry `start`/`end` offsets and parser errors derive positions from them, but every diagnostic is still a bare `{ message: string }` with an offset embedded in prose. There is no structured span, no error code, and no line/column mapping. Spans must become first-class fields of `Diagnostic`.

5. **Delimiter handling scales by duplication** (score: 6): Each new grouping delimiter adds two token interfaces, two lexer branches, and a special case in `parsePrimary`. The parser already branches on `leftParen || leftBrace` and re-derives the expected closer via ternaries. A third delimiter (e.g., `[`…`]`) would triple this pattern. Delimiters should be modeled as a data-driven set with a single open/close pairing rule.

6. **Token naming is inconsistent** (score: 7): The operator token interface is named `OperatorNode` while every sibling is named `*Token`, and "node" collides with AST terminology (`AstNode`). This invites confusion between lexical tokens and syntactic nodes; the interface should be renamed before more token types are added.

7. **Mutual recursion between `evaluate` and `evaluateStatement`** (score: 9): The evaluator's `evaluate` function calls `evaluateStatement` for block bodies and program bodies, and `evaluateStatement` calls `evaluate` for initializers and expression statements. This pair must live in the same file forever and cannot be split into separate modules without circular imports. The fix is to inline the `variableDecl` case into `evaluate`'s switch or eliminate `evaluateStatement` entirely.

8. **Top-level environment ownership is undefined** (score: 8): `evaluateProgram` creates a root environment and mutates it via `let` declarations. While this works for simple programs, there is no clear ownership model: who creates the root environment, and when should it be discarded? The architecture should define whether programs are pure (no side effects on shared state) or whether they can maintain persistent state across invocations.

9. **`StatementNode` type is circular** (score: 6): Defined as `VariableDeclNode | AstNode`, but `AstNode` includes `BlockNode`, which contains `StatementNode[]`. This makes the type unhelpful for exhaustiveness checks and conflates expressions with statements. Separate `ExpressionNode` (what arithmetic produces) from `StatementNode` (what blocks and programs collect).

10. **No distinction between program-level and block-level scoping** (score: 4): Both `evaluateProgram` and block evaluation create environments, but the semantics are identical. This is fine for now, but as the language grows (e.g., adding global vs. local variables, or module-level exports), the distinction will matter. The architecture should anticipate whether top-level bindings have different visibility rules than block-local ones.

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks. The recursion-depth limit is the most urgent because stack overflow crashes the process rather than producing a diagnostic.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use the proper parser and evaluator.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes behind the same AST seam.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. **Break mutual recursion in the evaluator** (score: 9): Inline the `variableDecl` case into `evaluate`'s switch statement and eliminate `evaluateStatement`, or restructure so that block evaluation dispatches directly without a separate function that calls back into `evaluate`. This unblocks splitting the evaluator into multiple files (e.g., `evaluator/expressions.ts`, `evaluator/statements.ts`, `evaluator/environment.ts`).

2. **Define program environment ownership** (score: 8): Clarify whether programs are pure (each invocation creates a fresh root environment) or whether they can maintain persistent state across invocations. Document the lifecycle: who creates the root environment, when it is discarded, and whether top-level bindings have different visibility rules than block-local ones.

3. **Structured diagnostics** (score: 8): Give `Diagnostic` a source span (start/end offsets or line/column), an error code, and a human-readable message. Update all emission sites — including the variable-related errors which currently lack positions or report incorrect ones. Tokens already carry positions; the remaining work is making spans first-class fields instead of prose embedded in messages.

4. **Enforce size limits via lint** (score: 7): Extend the ESLint configuration with function-length and file-size rules (e.g., `complexity`, `max-lines`, `max-lines-per-function`) so structural regressions are caught automatically rather than by review.

5. **Thread one depth budget through the pipeline** (score: 7): `executeTuff` should create a single `DepthBudget` and pass it to both `parse` and `evaluate`, so the combined parse+evaluate stack stays within one `MAX_DEPTH`-derived limit. Make `parseBlock` consume budget explicitly so deeply nested blocks cannot bypass the guard.

6. **Rename `OperatorNode` to `OperatorToken`** (score: 7): The interface name collides with AST terminology and breaks the `*Token` naming convention followed by every other token type. Update the interface, the `Token` union, and all imports.

7. **Model delimiters and lexing data-driven** (score: 6): Replace the if/else character dispatch in the lexer with a character → token-kind lookup table, and replace the paren/brace special-casing in `parsePrimary` with a generic "open delimiter → matching close delimiter" rule. New delimiters should then cost one table entry, not edits in three places. Add a keyword map for reserved words (`let`, future `fn`/`if`/`while`) so keyword recognition is a map lookup, not a string comparison in control flow.

8. **Separate expression and statement types** (score: 6): Define `ExpressionNode` as the union of nodes that `parseExpression` can return (`LiteralNode | UnaryNode | BinaryNode | VariableRefNode`). Define `StatementNode = VariableDeclNode | ExpressionNode`. Remove `BlockNode` from `AstNode` if blocks are only valid inside braces, or keep it but ensure the type hierarchy is acyclic and useful for exhaustiveness checks.

9. **Implement full language features** (score: 5): Add support for functions, control flow (`if`/`while`/`for`), and other Tuff language constructs as defined in the language specification. Each new construct should follow the pattern established by blocks: new token types, parser productions, evaluator cases, and tests.

10. **Build CLI interface** (score: 4): Create a command-line tool that reads Tuff source from files or stdin and executes it, printing results or formatted diagnostics.

11. **Add comprehensive test coverage for top-level programs** (score: 3): The current test suite covers block-scoped variables but lacks comprehensive tests for top-level programs. Add tests for: multiple top-level declarations, redeclaration behavior, undefined variable references at top level, interaction between top-level and block-scoped bindings, and empty programs.
