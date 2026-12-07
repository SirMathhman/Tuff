# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of parsing and evaluating Tuff source to produce a result.
- **Value**: The runtime representation of a Tuff value (currently integers; future types may include floats, strings, booleans, etc.).
- **Diagnostic**: A structured error message that identifies what went wrong, where it happened, why it's an error, and how to fix it.

### Invariants

- Execution never throws exceptions; all failures are returned as diagnostics.
- The parser and evaluator are separate concerns with a clear boundary between them.
- All public API functions return `Result` types, not raw values or thrown errors.

## Structure

The codebase should follow a layered architecture with unidirectional dependencies:

```
src/
├── index.ts           # Public API entry point (re-exports)
├── parser/            # Lexing and parsing Tuff source into AST
│   ├── lexer.ts       # Tokenization
│   ├── parser.ts      # AST construction from tokens
│   └── ast.ts         # AST node type definitions
├── evaluator/         # AST evaluation to produce values
│   ├── evaluator.ts   # Tree-walking evaluator
│   └── value.ts       # Runtime value types
├── diagnostic/        # Error reporting infrastructure
│   └── diagnostic.ts  # Diagnostic types and formatting
└── result.ts          # Result monad implementation
```

### Dependency direction

- `index.ts` → `parser/`, `evaluator/`
- `evaluator/` → `parser/ast.ts`, `diagnostic/`, `result.ts`
- `parser/` → `diagnostic/`, `result.ts`
- No circular dependencies between layers.

### Module responsibilities

- **Lexer**: Converts source text into a stream of tokens. Pure function, no side effects.
- **Parser**: Builds an AST from tokens. Produces parse diagnostics for syntax errors.
- **Evaluator**: Walks the AST and computes values. Produces runtime diagnostics for semantic errors.
- **Diagnostic**: Defines structured error types with location information.
- **Result**: Provides `Ok`/`Err` types for error handling without exceptions.

## Potential Problems

1. **Exception-based error handling**: Current code throws `Error` instances. This makes control flow harder to follow and prevents callers from handling errors programmatically. Must be converted to Result types before the pattern spreads.

2. **No test coverage**: The project has zero tests. As the language grows, untested code paths will accumulate bugs. Tests should be added alongside every feature.

3. **Monolithic structure**: All logic currently lives in `index.ts`. As features are added, this file will become unwieldy. Split into modules early, before the codebase grows too large to refactor safely.

4. **No location tracking**: Diagnostics currently have no source position information. Adding spans/locations to the parser will require threading position data through the lexer.

5. **Integer-only limitation**: The current implementation only handles integer literals. Supporting floats, strings, and other types will require extending both the parser and evaluator.

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Future versions should impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use a proper parser and evaluator instead.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. **Convert to Result-based error handling**: Replace all `throw new Error()` with structured `Diagnostic` returns using a Result monad. This is the highest priority because it affects every function signature.

2. **Add test infrastructure**: Set up `bun test` with a test script in `package.json`. Write tests for all public API functions, including edge cases and error conditions.

3. **Split into modules**: Extract parser, evaluator, and diagnostic logic into separate files as described in the Structure section. Do this before adding new language features.

4. **Implement full language features**: Add support for variables, expressions, functions, control flow, and other Tuff language constructs as defined in the language specification.

5. **Add source location tracking**: Thread position information through the lexer and parser so diagnostics can report exact error locations.

6. **Build CLI interface**: Create a command-line tool that reads Tuff source from files or stdin and executes it.