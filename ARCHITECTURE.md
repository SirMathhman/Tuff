# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of lexing, parsing, and evaluating Tuff source to produce a result.
- **Token**: The lexical unit produced by the lexer (number literal, operator, delimiter). Tokens carry their source position.
- **AST node**: The syntactic structure produced by the parser. Nodes are plain data; they never contain evaluation logic.
- **Value**: The runtime representation of a Tuff value (currently integers; future types may include floats, strings, booleans, etc.).
- **Diagnostic**: A structured error that answers four questions: what went wrong, where it happened (source span), why it is an error, and how to fix it.
- **Grouping delimiter**: A matched pair of tokens — `(`…`)` or `{`…`}` — that wraps an expression and overrides precedence. Both pairs are semantically identical today; the language must decide whether braces ever diverge (e.g., blocks) before that distinction is load-bearing.

### Invariants

- Execution never throws exceptions; all failures are returned as `Result` values containing diagnostics.
- Lexing, parsing, and evaluation are separate concerns with a strict one-way boundary: each stage consumes the previous stage's output type only.
- All public API functions return `Result` types, never raw values or thrown errors.
- Diagnostics always carry a source location once locations exist; no diagnostic may be emitted without one.
- The evaluator performs no syntax analysis and the parser performs no arithmetic; division/modulo semantics live exclusively in the evaluator.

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
- **Evaluator**: Walks the AST and computes values. Produces runtime diagnostics for semantic errors (e.g., division by zero).
- **Diagnostic**: Defines structured error types with location information and a formatter.
- **Result**: Provides `Ok`/`Err` types for error handling without exceptions.

### Evaluation strategy

Evaluation is direct tree-walking over the AST. This is acceptable at current scale. If performance ever matters, the AST is the stable seam: a compiler/bytecode backend can replace `evaluator/` without touching `parser/`.

### Tooling

- **Tests**: `bun test`; unit tests live alongside the public API (`index.test.ts`) and should grow per-module as the codebase splits.
- **Typecheck**: `tsc --noEmit` must pass with no errors.
- **Lint**: ESLint (`eslint.config.mjs`) with `@eslint/js` recommended and `typescript-eslint` recommended rules; `npm run lint` must pass with zero warnings. Lint configuration should additionally enforce size limits (see Future Work) so structural regressions are caught automatically.
- **Format**: Prettier owns all formatting (`format` / `format:check` scripts); ESLint must never emit formatting rules. The two tools are integrated via `eslint-config-prettier` (disables ESLint rules that could conflict with Prettier), and a single aggregate check script gates lint, format, typecheck, and tests together.

## Potential Problems

1. **Diagnostics lack structure**: Diagnostics are currently `{ message: string }` with no source span, error code, or fix suggestion. They do not yet answer "where" or "how to fix". Structured diagnostics should land before user-facing tooling exists.

2. **Integer-only limitation**: The implementation handles integer arithmetic only. Supporting floats, strings, and other types will require extending both the parser and evaluator, plus a decision on numeric overflow behavior (JS numbers silently lose precision beyond 2^53; BigInt may be preferable).

3. **Depth budgets are shared but not wired end-to-end**: `src/depth.ts` provides a single `MAX_DEPTH` budget, but `executeTuff` never threads one budget through the pipeline — the parser creates its own and the evaluator creates another, so total stack usage can reach roughly twice the intended limit. Additionally, `parsePrimary` recurses into `parseExpression` for parenthesized subexpressions without consuming budget at the parenthesis itself; the guard holds today only because `parseExpression` enters budget on its first call. Any future primary-level recursion (e.g., function-call arguments) must consume budget explicitly or it will be unguarded.

4. **Diagnostics report raw character offsets, not spans**: Tokens carry `start`/`end` offsets and parser errors derive positions from them, but every diagnostic is still a bare `{ message: string }` with an offset embedded in prose. There is no structured span, no error code, and no line/column mapping. Spans must become first-class fields of `Diagnostic`.

5. **Delimiter handling scales by duplication**: Each new grouping delimiter adds two token interfaces, two lexer branches, and a special case in `parsePrimary`. The parser already branches on `leftParen || leftBrace` and re-derives the expected closer via ternaries. A third delimiter (e.g., `[`…`]`) would triple this pattern. Delimiters should be modeled as a data-driven set with a single open/close pairing rule.

6. **Token naming is inconsistent**: The operator token interface is named `OperatorNode` while every sibling is named `*Token`, and "node" collides with AST terminology (`AstNode`). This invites confusion between lexical tokens and syntactic nodes; the interface should be renamed before more token types are added.

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks. The recursion-depth limit is the most urgent because stack overflow crashes the process rather than producing a diagnostic.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use the proper parser and evaluator.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes behind the same AST seam.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. **Structured diagnostics**: Give `Diagnostic` a source span (start/end offsets or line/column), an error code, and a human-readable message. Update all emission sites. Tokens already carry positions; the remaining work is making spans first-class fields instead of prose embedded in messages.

2. **Enforce size limits via lint**: Extend the ESLint configuration with function-length and file-size rules (e.g., `complexity`, `max-lines`, `max-lines-per-function`) so structural regressions are caught automatically rather than by review.

3. **Thread one depth budget through the pipeline**: `executeTuff` should create a single `DepthBudget` and pass it to both `parse` and `evaluate`, so the combined parse+evaluate stack stays within one `MAX_DEPTH`-derived limit. Make `parsePrimary` consume budget explicitly when descending into parenthesized subexpressions so future primary-level recursion cannot bypass the guard.

4. **Enforce the no-throw invariant**: The codebase invariant is "execution never throws exceptions," but `consumeOperator` in `parser.ts` still contains a defensive `throw`. Restructure so unreachable defensive throws are impossible by construction — e.g., have `isOperator`/`peekOperator` return the narrowed token directly, or pass the already-checked token into the consume step — rather than re-checking and throwing.

5. **Model delimiters and lexing data-driven**: Replace the if/else character dispatch in the lexer with a character → token-kind lookup table, and replace the paren/brace special-casing in `parsePrimary` with a generic "open delimiter → matching close delimiter" rule. New delimiters should then cost one table entry, not edits in three places. Also rename `OperatorNode` to `OperatorToken` so token naming is uniform and does not collide with AST terminology.

6. **Implement full language features**: Add support for variables, functions, control flow, and other Tuff language constructs as defined in the language specification.

7. **Build CLI interface**: Create a command-line tool that reads Tuff source from files or stdin and executes it, printing results or formatted diagnostics.
