# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of lexing, parsing, and evaluating Tuff source to produce a result.
- **Token**: The lexical unit produced by the lexer (number literal, operator, delimiter). Tokens carry their source position.
- **AST node**: The syntactic structure produced by the parser. Nodes are plain data; they never contain evaluation logic.
- **Value**: The runtime representation of a Tuff value (currently integers; future types may include floats, strings, booleans, etc.).
- **Diagnostic**: A structured error that answers four questions: what went wrong, where it happened (source span), why it is an error, and how to fix it.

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
├── parser/            # Lexing and parsing Tuff source into AST
│   ├── lexer.ts       # Tokenization (source -> tokens, with positions)
│   ├── parser.ts      # AST construction from tokens
│   └── ast.ts         # AST node type definitions
├── evaluator/         # AST evaluation to produce values
│   ├── evaluator.ts   # Tree-walking evaluator
│   └── value.ts       # Runtime value types
├── diagnostic/        # Error reporting infrastructure
│   └── diagnostic.ts  # Diagnostic types, constructors, formatting
└── result.ts          # Result monad implementation
```

### Dependency direction

- `index.ts` → `parser/`, `evaluator/`
- `evaluator/` → `parser/ast.ts`, `diagnostic/`, `result.ts`
- `parser/` → `diagnostic/`, `result.ts`
- No circular dependencies between layers.

### Module responsibilities

- **Lexer**: Converts source text into a stream of tokens, recording each token's start/end position. Pure function, no side effects.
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

## Potential Problems

1. **Diagnostics lack structure**: Diagnostics are currently `{ message: string }` with no source span, error code, or fix suggestion. They do not yet answer "where" or "how to fix". Structured diagnostics should land before user-facing tooling exists.

2. **Integer-only limitation**: The implementation handles integer arithmetic only. Supporting floats, strings, and other types will require extending both the parser and evaluator, plus a decision on numeric overflow behavior (JS numbers silently lose precision beyond 2^53; BigInt may be preferable).

3. **Recursion depth limits are partial**: The parser caps unary nesting at `MAX_DEPTH`, but binary-expression nesting (`1+(1+(1+...))`) and evaluator recursion are unbounded. Deeply nested input can still overflow the stack. A single shared depth budget across parse and evaluate is needed.

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks. The recursion-depth limit is the most urgent because stack overflow crashes the process rather than producing a diagnostic.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use the proper parser and evaluator.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes behind the same AST seam.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. **Structured diagnostics**: Give `Diagnostic` a source span (start/end offsets or line/column), an error code, and a human-readable message. Update all emission sites. Tokens must carry positions so the parser and lexer can attach spans.

2. **Enforce size limits via lint**: Extend the ESLint configuration with function-length and file-size rules (e.g., `complexity`, `max-lines`, `max-lines-per-function`) so structural regressions are caught automatically rather than by review.

3. **Unify recursion-depth protection**: Apply a single depth budget across parsing and evaluation so that deeply nested expressions produce a diagnostic instead of a stack overflow, regardless of whether nesting comes from unary operators or binary chains.

4. **Implement full language features**: Add support for variables, functions, control flow, and other Tuff language constructs as defined in the language specification.

5. **Build CLI interface**: Create a command-line tool that reads Tuff source from files or stdin and executes it, printing results or formatted diagnostics.
