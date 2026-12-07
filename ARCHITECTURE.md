# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of lexing, parsing, and evaluating Tuff source to produce a result.
- **Token**: The lexical unit produced by the lexer (number literal, operator, delimiter). Tokens carry their source position.
- **AST node**: The syntactic structure produced by the parser. Nodes are plain data; they never contain evaluation logic.
- **Value**: The runtime representation of a Tuff value (currently integers; future types may include floats, strings, booleans, etc.).
- **Environment**: The runtime mapping from variable names to values. Environments form a chain (parent pointers) to model lexical scoping. Block evaluation creates a child environment; lookups walk the chain until a binding is found or the root is reached.
- **Statement**: A unit of execution inside a block — either a variable declaration (`let x = expr`) or a bare expression whose value becomes the block's result.
- **Diagnostic**: A structured error that answers four questions: what went wrong, where it happened (source span), why it is an error, and how to fix it.
- **Grouping delimiter**: A matched pair of tokens — `(`…`)` or `{`…`}` — that wraps an expression and overrides precedence. Braces now carry semantic weight (blocks with statements); parentheses remain pure grouping.

### Invariants

- Execution never throws exceptions; all failures are returned as `Result` values containing diagnostics.
- Lexing, parsing, and evaluation are separate concerns with a strict one-way boundary: each stage consumes the previous stage's output type only.
- All public API functions return `Result` types, never raw values or thrown errors.
- Diagnostics always carry a source location once locations exist; no diagnostic may be emitted without one.
- The evaluator performs no syntax analysis and the parser performs no arithmetic; division/modulo semantics live exclusively in the evaluator.
- Variable bindings are lexically scoped: a block creates a child environment, and bindings made inside a block are invisible outside it.
- No function pair may be mutually recursive across module boundaries; if two stages need each other, pass the dependency as a parameter.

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
- No circular dependencies between layers.

### Module responsibilities

- **Lexer**: Converts source text into a stream of tokens, recording each token's start/end position. Pure function, no side effects. Token recognition should be table-driven (a character → token-kind map) rather than a growing if/else chain, so adding delimiters or operators does not require editing control flow.
- **Parser**: Builds an AST from tokens. Produces parse diagnostics for syntax errors. Recursive-descent levels (expression, term, unary, primary) stay inside this module.
- **Evaluator**: Walks the AST and computes values. Manages an `Environment` chain for variable bindings. Produces runtime diagnostics for semantic errors (e.g., division by zero, undefined variable). Block evaluation creates a child environment so that bindings are scoped to the block.
- **Diagnostic**: Defines structured error types with location information and a formatter.
- **Result**: Provides `Ok`/`Err` types for error handling without exceptions.

### Evaluation strategy

Evaluation is direct tree-walking over the AST. This is acceptable at current scale. The evaluator manages an `Environment` chain for variable bindings; block evaluation creates child environments to enforce lexical scoping. If performance ever matters, the AST is the stable seam: a compiler/bytecode backend can replace `evaluator/` without touching `parser/`.

### Tooling

- **Tests**: `bun test`; unit tests live alongside the public API (`index.test.ts`) and should grow per-module as the codebase splits.
- **Typecheck**: `tsc --noEmit` must pass with no errors.
- **Lint**: ESLint (`eslint.config.mjs`) with `@eslint/js` recommended and `typescript-eslint` recommended rules; `npm run lint` must pass with zero warnings. Lint configuration should additionally enforce size limits (see Future Work) so structural regressions are caught automatically.
- **Format**: Prettier owns all formatting (`format` / `format:check` scripts); ESLint must never emit formatting rules. The two tools are integrated via `eslint-config-prettier` (disables ESLint rules that could conflict with Prettier), and a single aggregate check script gates lint, format, typecheck, and tests together.

## Potential Problems

1. **Diagnostics lack structure**: Diagnostics are currently `{ message: string }` with no source span, error code, or fix suggestion. They do not yet answer "where" or "how to fix". Structured diagnostics should land before user-facing tooling exists. New diagnostics introduced with variable declarations (undefined variable, expected identifier after `let`, expected `=`) compound this problem — some lack positions entirely, others report the wrong position.

2. **Integer-only limitation**: The implementation handles integer arithmetic only. Supporting floats, strings, and other types will require extending both the parser and evaluator, plus a decision on numeric overflow behavior (JS numbers silently lose precision beyond 2^53; BigInt may be preferable).

3. **Depth budgets are shared but not wired end-to-end**: `src/depth.ts` provides a single `MAX_DEPTH` budget, but `executeTuff` never threads one budget through the pipeline — the parser creates its own and the evaluator creates another, so total stack usage can reach roughly twice the intended limit. Additionally, `parseBlock` does not consume depth budget itself; deeply nested blocks rely solely on `parsePrimary`'s per-brace guard. Any future primary-level recursion (e.g., function-call arguments) must consume budget explicitly or it will be unguarded.

4. **Diagnostics report raw character offsets, not spans**: Tokens carry `start`/`end` offsets and parser errors derive positions from them, but every diagnostic is still a bare `{ message: string }` with an offset embedded in prose. There is no structured span, no error code, and no line/column mapping. Spans must become first-class fields of `Diagnostic`.

5. **Delimiter handling scales by duplication**: Each new grouping delimiter adds two token interfaces, two lexer branches, and a special case in `parsePrimary`. The parser already branches on `leftParen || leftBrace` and re-derives the expected closer via ternaries. A third delimiter (e.g., `[`…`]`) would triple this pattern. Delimiters should be modeled as a data-driven set with a single open/close pairing rule.

6. **Token naming is inconsistent**: The operator token interface is named `OperatorNode` while every sibling is named `*Token`, and "node" collides with AST terminology (`AstNode`). This invites confusion between lexical tokens and syntactic nodes; the interface should be renamed before more token types are added.

7. **Mutual recursion between `evaluate` and `evaluateStatement`**: The evaluator's `evaluate` function calls `evaluateStatement` for block bodies, and `evaluateStatement` calls `evaluate` for initializers and expression statements. This pair must live in the same file forever and cannot be split into separate modules without circular imports. The fix is to inline the `variableDecl` case into `evaluate`'s switch or eliminate `evaluateStatement` entirely.

8. **Variable scoping is flat**: The `Environment` is a single flat `Map<string, number>`. Blocks do not create local scopes — variables declared inside a block leak into the enclosing scope, and shadowing is destructive (the outer binding is overwritten, not restored). This will produce surprising behavior as the language grows. Environments must form a chain with parent pointers, and block evaluation must create/restore child environments.

9. **`StatementNode` type is circular**: Defined as `VariableDeclNode | AstNode`, but `AstNode` includes `BlockNode`, which contains `StatementNode[]`. This makes the type unhelpful for exhaustiveness checks and conflates expressions with statements. Separate `ExpressionNode` (what arithmetic produces) from `StatementNode` (what blocks collect).

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks. The recursion-depth limit is the most urgent because stack overflow crashes the process rather than producing a diagnostic.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use the proper parser and evaluator.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes behind the same AST seam.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. **Break mutual recursion in the evaluator**: Inline the `variableDecl` case into `evaluate`'s switch statement and eliminate `evaluateStatement`, or restructure so that block evaluation dispatches directly without a separate function that calls back into `evaluate`. This unblocks splitting the evaluator into multiple files (e.g., `evaluator/expressions.ts`, `evaluator/statements.ts`, `evaluator/environment.ts`).

2. **Implement lexical scoping**: Change `Environment` from a flat `Map` to a chain with parent pointers. Block evaluation creates a child environment (`createChildEnv(parent)`), evaluates statements in it, and discards it on exit. Variable lookups walk the chain. This makes `{ let x = 1; { let x = 2; x } }` behave correctly: the inner `x` shadows the outer only within the inner block.

3. **Structured diagnostics**: Give `Diagnostic` a source span (start/end offsets or line/column), an error code, and a human-readable message. Update all emission sites — including the new variable-related errors which currently lack positions or report incorrect ones. Tokens already carry positions; the remaining work is making spans first-class fields instead of prose embedded in messages.

4. **Enforce size limits via lint**: Extend the ESLint configuration with function-length and file-size rules (e.g., `complexity`, `max-lines`, `max-lines-per-function`) so structural regressions are caught automatically rather than by review.

5. **Thread one depth budget through the pipeline**: `executeTuff` should create a single `DepthBudget` and pass it to both `parse` and `evaluate`, so the combined parse+evaluate stack stays within one `MAX_DEPTH`-derived limit. Make `parseBlock` consume budget explicitly so deeply nested blocks cannot bypass the guard.

6. **Rename `OperatorNode` to `OperatorToken`**: The interface name collides with AST terminology and breaks the `*Token` naming convention followed by every other token type. Update the interface, the `Token` union, and all imports.

7. **Model delimiters and lexing data-driven**: Replace the if/else character dispatch in the lexer with a character → token-kind lookup table, and replace the paren/brace special-casing in `parsePrimary` with a generic "open delimiter → matching close delimiter" rule. New delimiters should then cost one table entry, not edits in three places. Add a keyword map for reserved words (`let`, future `fn`/`if`/`while`) so keyword recognition is a map lookup, not a string comparison in control flow.

8. **Separate expression and statement types**: Define `ExpressionNode` as the union of nodes that `parseExpression` can return (`LiteralNode | UnaryNode | BinaryNode | VariableRefNode`). Define `StatementNode = VariableDeclNode | ExpressionNode`. Remove `BlockNode` from `AstNode` if blocks are only valid inside braces, or keep it but ensure the type hierarchy is acyclic and useful for exhaustiveness checks.

9. **Implement full language features**: Add support for functions, control flow (`if`/`while`/`for`), and other Tuff language constructs as defined in the language specification. Each new construct should follow the pattern established by blocks: new token types, parser productions, evaluator cases, and tests.

10. **Build CLI interface**: Create a command-line tool that reads Tuff source from files or stdin and executes it, printing results or formatted diagnostics.
