# Tuff Architecture

## Definitions

- **Tuff source**: a string of text that the interpreter accepts as input.
- **Token**: a positioned unit of source produced by the lexer (`INT`, `PLUS`, `MINUS`, `MULTIPLY`, `DIVIDE`, `LPAREN`, `RPAREN`, `EOF`).
- **Expression**: the AST root — a value built from integer literals combined by operators.
- **Precedence level**: a rank at which operators bind. Operators at the same level are left-associative; a higher level binds tighter than a lower one (e.g. `*` binds tighter than `+`).
- **Result monad**: the project's error-handling convention. Every fallible operation returns `Result<T, E>`; `throw` is banned by lint.
- **Structured diagnostic**: an error value that identifies _what_ failed, _where_ in the source it occurred, _why_ it is an error, and _what the caller can do_ to fix it.

## Structure

The package is a small interpreter built as a strict one-way pipeline. Each stage owns one transformation and knows nothing about the stages after it:

```
index.ts          <- public API (re-exports only; no logic)
  +-- interpreter.ts   <- orchestration: source -> Result<number>
       +-- lexer.ts    <- source string -> positioned Token[]
       +-- parser.ts   <- Token[] -> Expression (recursive descent)
       +-- ast.ts      <- AST node type definitions (leaf)
       +-- errors.ts   <- structured diagnostics + formatter (leaf)
```

**Dependency direction:** `index -> interpreter -> {lexer, parser, ast, errors}`. No module may import from a module that imports it (no cycles). `ast.ts` and `errors.ts` are leaf modules; they import nothing from the package.

### Module responsibilities

| Module           | Responsibility                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `index.ts`       | Re-export the public surface (`interpretTuff`, `lex`, `parse`, `Result`, the AST and diagnostic types). No logic. |
| `interpreter.ts` | Orchestrate lex -> parse -> evaluate. The only module that calls all three.                                       |
| `lexer.ts`       | Convert raw source into a flat, positioned token array. Report the first invalid character.                       |
| `parser.ts`      | Consume tokens and build an AST via recursive descent, one function per precedence level.                         |
| `ast.ts`         | Define AST node types as a binary tree. Pure type definitions.                                                    |
| `errors.ts`      | Define the structured diagnostic union and its user-facing formatter.                                             |

### The AST is a binary tree, not a flat list

The ideal AST represents an expression as a tree whose shape encodes operator precedence:

```
Expression = IntLiteral | BinaryOp
IntLiteral = { kind: "int"; value: number }
BinaryOp   = { kind: "binop"; op: BinOp; left: Expression; right: Expression }
```

A flat `Term[]` (a list of `{ op, value }`) is a degenerate case that only works when every operator shares one precedence level. The moment the grammar gains a second level (`*`/`/`), a flat list cannot express that `2 + 3 * 4` groups as `2 + (3 * 4)`. The binary tree expresses grouping structurally, so adding an operator never changes the node shape — only the parser rules and the evaluator's `switch`.

### The parser is recursive descent, one function per level

The ideal parser has one function per precedence level, each calling the next tighter level:

```
parseExpression -> parse additive level (left-assoc + / -), folding parseTerm
parseTerm       -> parse multiplicative level (left-assoc * /), folding parseFactor
parseFactor     -> parse INT or a parenthesized parseExpression
```

This is the industry-standard structure for a small interpreter. It generalizes cleanly: a new operator at an existing level is a new token plus a new case in that level's loop; a new precedence level is a new function between two existing ones. The mutual recursion is local to `parser.ts` and bounded by grammar depth, so it does not create cross-file cycles. If the parser ever must be split across files, pass the tighter-level function as a parameter rather than importing it, to keep the dependency direction one-way.

### Evaluation is a candidate for its own module

Today `evaluate` lives inside `interpreter.ts` alongside the lex → parse → evaluate orchestration. That is fine while the AST has two node kinds. Once the grammar adds more node types (unary operators, comparisons, variables, calls), `evaluate` will grow and should move to a dedicated `evaluator.ts`, leaving `interpreter.ts` as thin orchestration. When that split happens, the evaluator should take an explicit environment/context parameter from the start so future state (variables, closures) threads through without reshaping the call chain.

## Potential Problems

- **Runtime failures are silent.** `evaluate` is typed to return `number`, so `1 / 0` yields `Infinity` and `0 / 0` yields `NaN` with no diagnostic, even though the public API is `Result<number>`. Make evaluation fallible (`Result<number, TuffError>`) and add an `EvalError` kind before any feature that can fail at runtime.
- **Diagnostics lack a `hint`.** Errors answer _what_, _where_, and _why_, but not _what to do_. Add a `hint` field so each diagnostic is actionable.
- **No negative literals or unary minus.** A leading `-` is rejected today. `parseFactor` already has the shape for a unary prefix; adding it is a local change.

## Security

- The interpreter operates on untrusted string input. The lexer rejects any input that does not match the grammar; it never evaluates arbitrary code.
- No `eval`, `Function`, or dynamic code execution. The parser builds a data structure (AST); the evaluator walks it.
- Integer overflow: `Number` is a 64-bit float. Acceptable for a calculator-style tool; if Tuff ever needs arbitrary-precision integers, switch to `BigInt` at the lexer boundary.
- Unbounded input: the lexer and parser are both single-pass O(n). A pathologically long source is bounded only by memory; if Tuff is ever exposed to untrusted bulk input, cap source length at the `interpretTuff` boundary.

## Performance

- The interpreter is called on short strings (a few characters to a few hundred). No performance concern at this scale.
- The lexer's single-pass scan, the parser's recursive-descent walk, and the evaluator's tree walk are all O(n) in source length. No optimization is needed until profiling shows otherwise.

## Future Work

1. **Make evaluation fallible.** Change `evaluate` to return `Result<number, TuffError>`; add an `EvalError` kind to `TuffError`; turn division by zero into a structured diagnostic. This closes the gap where the public API is typed `Result<number>` but can carry `Infinity`/`NaN`.
2. **Enrich diagnostics.** Add a `hint` field to `TuffError`; keep `formatError` as the single place that renders diagnostics for users.
3. **Support negative literals and unary minus** in `parseFactor`.
4. **Split evaluation into its own module** (`evaluator.ts`) once the AST gains more node kinds, keeping `interpreter.ts` as pure lex → parse → evaluate orchestration.
5. **Introduce a validation stage between parse and evaluate** as the grammar grows beyond arithmetic (variables, functions), so structural errors are caught before evaluation.
6. **Cap source length at the `interpretTuff` boundary** for untrusted bulk input.
