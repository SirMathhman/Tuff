# Tuff Architecture

## Definitions

- **Tuff source**: a string of text that the interpreter accepts as input.
- **Term**: a single integer literal (e.g. `"42"`).
- **Expression**: a sum of one or more terms joined by `+` (e.g. `"1 + 2 + 3"`).
- **Result monad**: the project's error-handling convention. Every fallible operation returns `Result<T, E>`; `throw` is banned by lint.
- **Structured error**: an error value that identifies *what* failed, *where* in the source it occurred, *why* it is an error, and *what the caller can do* to fix it.

## Structure

The package is a small interpreter. As it grows, it should split into focused modules with a strict one-way dependency direction:

```
index.ts          ← public API (re-exports only; no logic)
  └─ interpreter.ts   ← top-level entry: source → Result<number>
       ├─ lexer.ts    ← source string → token stream
       ├─ parser.ts   ← token stream → AST (Expression node)
       ├─ ast.ts      ← AST node type definitions
       └─ errors.ts   ← structured error types (discriminated union)
```

**Dependency direction:** `index → interpreter → {lexer, parser, ast, errors}`. No module may import from a module that imports it (no cycles). `ast.ts` and `errors.ts` are leaf modules imported by others; they import nothing from the package.

### Module responsibilities

| Module | Responsibility |
|---|---|
| `index.ts` | Re-export the public surface: `Result`, `OkResult`, `ErrResult`, `interpretTuff`. No logic. |
| `interpreter.ts` | Orchestrate lex → parse → evaluate. The only module that calls all three. |
| `lexer.ts` | Convert raw source into a flat token array (`INT`, `PLUS`, `EOF`). Report position on failure. |
| `parser.ts` | Consume tokens and build an AST. Enforce grammar (sum of integer literals). |
| `ast.ts` | Define AST node types (e.g. `IntLiteral`, `Sum`). Pure type definitions. |
| `errors.ts` | Define the structured error union (e.g. `LexError`, `ParseError`, `EvalError`) with `message`, `position`, and `hint` fields. |

## Potential Problems

- **Ad-hoc string splitting** (current state): `split("+")` is fragile. It does not track positions, cannot distinguish `"1 + 2"` from `"1+2"` for error reporting, and will silently accept or reject inputs in ways that are hard to reason about as the grammar grows (e.g. negative numbers, other operators).
- **Misleading error messages**: the current error says "expected an integer literal" even though sums are valid. Errors must describe the *actual* expectation.
- **No position information**: errors report the whole source string, not the offending character offset. As the grammar grows, callers will need to know *where* in the source the problem is.
- **Single-file growth**: if the grammar expands beyond addition (subtraction, multiplication, parentheses), keeping everything in `index.ts` will make the file unmanageable. Split into the modules above before adding a second operator.

## Security

- The interpreter operates on untrusted string input. The lexer must reject or safely handle any input that does not match the grammar; it must never evaluate arbitrary code.
- No `eval`, `Function`, or dynamic code execution. The parser builds a data structure (AST); the evaluator walks it.
- Integer overflow: `Number` is a 64-bit float. For a calculator-style tool this is acceptable, but if Tuff ever needs arbitrary-precision integers, switch to `BigInt` at the lexer boundary.

## Performance

- The interpreter is called on short strings (a few characters to a few hundred). No performance concern at this scale.
- If the grammar grows to support very long expressions, the lexer's single-pass scan and the parser's recursive-descent walk are both O(n) in source length. No optimization needed until profiling shows otherwise.

## Future Work

1. **Replace string splitting with a proper lexer + parser.** Introduce `lexer.ts`, `parser.ts`, and `ast.ts` per the structure above. The lexer emits positioned tokens; the parser builds an AST; the evaluator walks it. This is the single highest-value structural change and should happen before a second operator is added.
2. **Structured errors.** Replace the plain-string error with a discriminated union in `errors.ts` carrying `kind`, `message`, `position` (character offset), and `hint`. The public `Result<number>` error type becomes this union.
3. **Extend the grammar.** Once the lexer/parser exist, adding operators (`-`, `*`, `/`), parentheses, and negative literals is a matter of extending the token set and parser rules.
4. **Move public API to `index.ts` re-exports.** Once logic lives in `interpreter.ts`, `index.ts` becomes a thin re-export barrel, making the public surface explicit and stable.
