# Tuff Architecture

## Definitions

- **Tuff source**: a string of text that the interpreter accepts as input.
- **Token**: a positioned unit of source produced by the lexer (`INT`, `PLUS`, `MINUS`, `EOF`).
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

## Potential Problems

- **Flat term list does not scale to precedence.** The current `Sum { terms: Term[] }` assumes a single precedence level. The moment a tighter operator is added to the flat list, it would compute left-to-right (e.g. `2 + 3 * 4` as `12`, not `14`). Move to the binary `BinaryOp` tree before adding a second precedence level.
- **Single-level parse loop.** The current `while (PLUS || MINUS)` loop handles one precedence level. It generalizes to more operators at that level but not to new levels. Replace it with the recursive-descent functions above.
- **`Term` naming conflates operator and operand.** `Term { op, value }` is not a "term" in the grammar sense; it is an operand with its leading operator. The binary tree removes this conflation (`BinaryOp` carries the operator; `IntLiteral` carries the value).
- **Diagnostics lack a `hint`.** Errors currently answer _what_, _where_, and _why_, but not _what to do_. Add a `hint` field so each diagnostic is actionable, and an `EvalError` kind for runtime failures (e.g. division by zero) once the grammar supports them.

## Security

- The interpreter operates on untrusted string input. The lexer rejects any input that does not match the grammar; it never evaluates arbitrary code.
- No `eval`, `Function`, or dynamic code execution. The parser builds a data structure (AST); the evaluator walks it.
- Integer overflow: `Number` is a 64-bit float. Acceptable for a calculator-style tool; if Tuff ever needs arbitrary-precision integers, switch to `BigInt` at the lexer boundary.
- Unbounded input: the lexer and parser are both single-pass O(n). A pathologically long source is bounded only by memory; if Tuff is ever exposed to untrusted bulk input, cap source length at the `interpretTuff` boundary.

## Performance

- The interpreter is called on short strings (a few characters to a few hundred). No performance concern at this scale.
- The lexer's single-pass scan, the parser's recursive-descent walk, and the evaluator's tree walk are all O(n) in source length. No optimization is needed until profiling shows otherwise.

## Future Work

1. **Adopt the binary AST.** Replace `Sum { terms: Term[] }` with `BinaryOp { op, left, right }` so the tree shape encodes precedence. Update the parser and evaluator to build and walk the tree.
2. **Convert the parser to recursive descent.** Replace the single-level loop with `parseExpression` / `parseTerm` / `parseFactor`, one function per precedence level.
3. **Add a second precedence level.** Introduce `*` and `/` (and `EvalError` for division by zero) to prove the binary tree and recursive-descent structure generalize.
4. **Enrich diagnostics.** Add a `hint` field to `TuffError` and an `EvalError` kind; keep `formatError` as the single place that renders diagnostics for users.
5. **Support parentheses and negative literals.** `parseFactor` already has the shape for both: a parenthesized `parseExpression` and a unary-minus prefix.
