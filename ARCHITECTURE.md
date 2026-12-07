# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of lexing, parsing, and evaluating Tuff source to produce a result.
- **Token**: The lexical unit produced by the lexer (number literal, operator, delimiter). Tokens carry their source position.
- **AST node**: The syntactic structure produced by the parser. Nodes are plain data; they never contain evaluation logic.
- **Value**: The runtime representation of a Tuff value (currently integers; future types may include floats, strings, booleans, etc.).
- **InternalValue**: The evaluator's internal type union (`number | BooleanValue | Reference`). `BooleanValue` wraps boolean literals to distinguish them from numbers for type-safe comparisons. References are indirection cells that point to a variable slot in a specific environment. They are created by `&name` and resolved by `*expr`.
- **Reference**: A pointer-like structure `{ env: Environment, name: string, mutable: boolean }` that identifies a variable slot by its containing environment and name. References enable aliasing: multiple references can point to the same slot, and mutation through one is visible through another. The `mutable` flag records whether the reference was created with `&mut`; write access (`*r = v`) is permitted only through mutable references.
- **Mutability**: A property of variable bindings and references. A binding declared `let mut x` may be reassigned directly (`x = v`) or written through a mutable reference (`*r = v`). A binding declared `let x` is immutable: both forms must be rejected. Mutability is enforced at evaluation time against the binding's declaration, not merely against the reference used for the write.
- **Environment**: The runtime mapping from variable names to values. Environments form a chain (parent pointers) to model lexical scoping. Block evaluation creates a child environment; lookups walk the chain until a binding is found or the root is reached.
- **Statement**: A unit of execution inside a block or program — either a variable declaration (`let [mut] x = expr`), an assignment (`x = expr`), a dereference assignment (`*expr = value`), or a bare expression whose value becomes the enclosing scope's result.
- **Program**: The top-level sequence of statements produced by parsing. A program is evaluated in a root environment; its result is the value of its last statement.
- **Diagnostic**: A structured error that answers four questions: what went wrong, where it happened (source span), why it is an error, and how to fix it.
- **Grouping delimiter**: A matched pair of tokens — `(`…`)` or `{`…`}` — that wraps an expression and overrides precedence. Braces now carry semantic weight (blocks with statements); parentheses remain pure grouping.
- **Reference operator (`&` / `&mut`)**: A prefix unary operator that takes the address of a named variable, producing a `Reference` value. `&mut` marks the resulting reference as writable. Only valid on identifiers (not arbitrary expressions). Taking `&mut` of an immutable binding is an error.
- **Dereference operator (`*`)**: A prefix unary operator that resolves a `Reference` to its underlying value. Errors if applied to a non-reference.
- **Dereference assignment (`*expr = value`)**: A statement form that writes through a mutable reference. The target expression must evaluate to a mutable `Reference`; the write updates the referenced slot in its owning environment.

### Invariants

- Execution never throws exceptions; all failures are returned as `Result` values containing diagnostics.
- Lexing, parsing, and evaluation are separate concerns with a strict one-way boundary: each stage consumes the previous stage's output type only.
- All public API functions return `Result` types, never raw values or thrown errors.
- Diagnostics always carry a source location once locations exist; no diagnostic may be emitted without one.
- The evaluator performs no syntax analysis and the parser performs no arithmetic; division/modulo semantics live exclusively in the evaluator.
- Variable bindings are lexically scoped: a block creates a child environment, and bindings made inside a block are invisible outside it. Top-level programs create a root environment whose bindings persist for the duration of program execution.
- No function pair may be mutually recursive across module boundaries; if two stages need each other, pass the dependency as a parameter.
- The evaluator must not contain mutual recursion between expression evaluation and statement dispatch; this constraint enables future file splitting.
- References are resolved lazily: `&x` captures a pointer to the variable slot, not a snapshot of the value. Mutation through one reference is visible through all references to the same slot.
- The `*` token is context-sensitive: prefix position means dereference, infix position means multiplication. The parser must distinguish these structurally (via precedence levels), not by inspecting adjacent tokens.
- Mutability is enforced at every write site: direct assignment to an immutable binding, `&mut` on an immutable binding, and `*r = v` through an immutable reference are all errors. The `mutable` flag on a declaration must be stored with the binding and consulted by every assignment path.
- Statement-level disambiguation (e.g., dereference assignment vs. dereference expression) must not rely on speculative backtracking over partially parsed subtrees; productions should be structured so the decision is made from token shape alone.
- If-else branches parse full expressions via `parseExpression`, meaning the if-else "absorbs" trailing binary operators into its last branch. For example, `if (true) 1 else 2 + 3` parses as `if (true) 1 else (2 + 3)`. This is intentional: if-else is a primary-level expression whose branches have the same precedence as any other expression context. To use an if-else result in arithmetic, parenthesize it: `(if (true) 1 else 2) * 3`.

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
- **Parser**: Builds an AST from tokens. Produces parse diagnostics for syntax errors. Recursive-descent levels (expression, term, unary, primary) stay inside this module. The top-level `parse` function produces a `ProgramNode` containing a sequence of statements separated by semicolons. Prefix operators (`-`, `&`, `*`) are handled in the unary level; binary operators are handled at their respective precedence levels. The `*` disambiguation (prefix dereference vs. infix multiplication) must be structural, not heuristic. Statement forms (`let`, assignment, dereference assignment, expression) are decided from token shape alone — no speculative backtracking over parsed subtrees.
- **Evaluator**: Walks the AST and computes values. Manages an `Environment` chain for variable bindings, including each binding's mutability. Produces runtime diagnostics for semantic errors (e.g., division by zero, undefined variable, dangling reference, type mismatch on dereference, write through an immutable binding or reference). Program evaluation creates a root environment; block evaluation creates a child environment so that bindings are scoped to the block. The evaluator uses an `InternalValue` type (`number | Reference`) internally and exposes only `number` at the public boundary. The evaluator must avoid mutual recursion between `evaluate` and statement dispatch to enable future file splitting. All recursive calls must propagate the current environment and depth budget explicitly.
- **Diagnostic**: Defines structured error types with location information and a formatter.
- **Result**: Provides `Ok`/`Err` types for error handling without exceptions.

### Evaluation strategy

Evaluation is direct tree-walking over the AST. This is acceptable at current scale. The evaluator manages an `Environment` chain for variable bindings; program evaluation creates a root environment, and block evaluation creates child environments to enforce lexical scoping. References (`&name`) capture a pointer to a variable slot in a specific environment; dereferences (`*expr`) resolve through the pointer chain to the underlying numeric value. The evaluator uses an internal `InternalValue` type (`number | Reference`) and exposes only `number` at the public API boundary. If performance ever matters, the AST is the stable seam: a compiler/bytecode backend can replace `evaluator/` without touching `parser/`.

### Tooling

- **Tests**: `bun test`; unit tests live alongside the public API (`index.test.ts`) and should grow per-module as the codebase splits.
- **Typecheck**: `tsc --noEmit` must pass with no errors.
- **Lint**: ESLint (`eslint.config.mjs`) with `@eslint/js` recommended and `typescript-eslint` recommended rules; `bun run lint` must pass with zero warnings. Lint configuration should additionally enforce size limits (see Future Work) so structural regressions are caught automatically.
- **Format**: Prettier owns all formatting (`format` / `format:check` scripts); ESLint must never emit formatting rules. The two tools are integrated via `eslint-config-prettier` (disables ESLint rules that could conflict with Prettier), and a single aggregate check script gates lint, format, typecheck, and tests together.

## Potential Problems

1. ~~**Diagnostics lack structure**~~ (resolved): Diagnostics now include optional `SourceSpan` (start/end offsets) and `code` fields. Parser and lexer emission sites have been updated to include spans where token positions are available.

2. **Integer-only limitation** (score: 5): The implementation handles integer arithmetic only. Supporting floats, strings, and other types will require extending both the parser and evaluator, plus a decision on numeric overflow behavior (JS numbers silently lose precision beyond 2^53; BigInt may be preferable).

3. ~~**Depth budgets are shared but not wired end-to-end**~~ (resolved): Depth budget is now mandatory in the parser (no default parameters). Internal functions must receive the budget explicitly, making omissions compile-time errors.

4. ~~**Diagnostics report raw character offsets, not spans**~~ (resolved): Spans are now first-class fields of `Diagnostic` via the `SourceSpan` interface. Error codes are also supported for programmatic handling.

5. ~~**Delimiter handling scales by duplication**~~ (resolved): The lexer now uses data-driven lookup tables (`DELIMITER_MAP`, `SINGLE_CHAR_OPERATORS`, `TWO_CHAR_OPERATORS`) instead of if/else chains. Adding new delimiters requires only table entries.

6. ~~**Token naming is inconsistent**~~ (resolved): Renamed `OperatorNode` to `OperatorTokenInterface` to follow the `*Token` naming convention and avoid collision with AST terminology.

7. ~~**Mutual recursion between `evaluateInternal` and `evaluateStatement`**~~ (resolved): Consolidated into a single `evaluateNode` dispatch function, eliminating mutual recursion and enabling future file splitting.

8. **Top-level environment ownership is undefined** (score: 8): `evaluateProgram` creates a root environment and mutates it via `let` declarations. While this works for simple programs, there is no clear ownership model: who creates the root environment, and when should it be discarded? The architecture should define whether programs are pure (no side effects on shared state) or whether they can maintain persistent state across invocations.

9. ~~**`StatementNode` type is circular**~~ (resolved): Separated `ExpressionNode` from `StatementNode`. `ExpressionNode` is the union of nodes that `parseExpression` returns; `StatementNode` includes declarations, assignments, and expression nodes. The type hierarchy is now acyclic.

10. **No distinction between program-level and block-level scoping** (score: 4): Both `evaluateProgram` and block evaluation create environments, but the semantics are identical. This is fine for now, but as the language grows (e.g., adding global vs. local variables, or module-level exports), the distinction will matter. The architecture should anticipate whether top-level bindings have different visibility rules than block-local ones.

11. ~~**Environment propagation bug in unary evaluation**~~ (resolved): Fixed in earlier commit. All recursive calls now propagate the current environment explicitly.

12. ~~**Context-sensitive `*` disambiguation is heuristic**~~ (resolved): Removed `isStartOfExpression()` heuristic. The disambiguation is now structural: `parseUnary` handles prefix `*` (dereference), and the binary loop in `parseTerm` only sees infix `*` (multiplication) when a left operand exists.

13. **Reference semantics on reassignment are undocumented** (score: 6): When a mutable variable is reassigned, existing references to that slot silently resolve to the new value (pointer semantics). This may be intentional, but it is untested and undocumented. If value semantics are desired, references must snapshot at creation time.

14. ~~**Mutability of bindings is never enforced**~~ (resolved): Binding mutability is now fully enforced. The evaluator stores per-binding mutability via a `Binding` interface (`{ value, mutable }`) in the environment. Direct assignment to an immutable binding errors, `&mut` on an immutable binding errors at reference creation, and `*r = v` verifies both that the reference is mutable and that the target binding is mutable. Tests cover all enforcement paths.

15. **Dereference assignment uses speculative backtracking** (score: 7): `parseStatement` handles `*expr = value` by parsing a unary expression, then rewinding `state.pos` if no `=` follows. Backtracking works today but is fragile: it silently discards parse side effects, doubles work on failure, and will break as soon as statements can have observable structure beyond token position. Because `&`-references are only valid on identifiers, the dereference-assignment target is structurally limited — the statement production can decide between `derefAssign` and expression without backtracking (peek past `*` for an identifier followed by `=`), or the dereference form can be restricted to `*identifier = expr`.

16. **Nested references are broken** (score: 6): `&&x` parses (the parser allows `&` before any identifier, including one produced by `&`), but evaluation fails with "Cannot dereference a non-reference value" because `variableRef` returns the stored value as-is while `resolveValue` chases chains. Either restrict `&` targets to plain variables (parser-level) or make reference resolution follow chains consistently. Chained reads like `**&y` fail for the same reason.

17. ~~**The lexer fuses keywords into compound tokens**~~ (resolved): Keywords are now lexed individually (`let`, `mut`, `&` as separate tokens). The parser combines them where grammar decisions belong. Removed `mutable` flags from `LetKeywordToken` and `AmpersandToken`.

18. ~~**Lint error: `any` cast in dereference-assignment parsing**~~ (resolved): Fixed by saving the token reference before advancing `state.pos` rather than casting through `any`.

19. **Comparison operators lack chained-comparison semantics** (score: 5): The parser's `parseComparison` loop allows chaining (`1 < 2 < 3` parses as `(1 < 2) < 3` → `1 < 3` → `1`). While this works mechanically because comparisons return 0/1, it produces mathematically misleading results. Most languages either forbid chaining or define explicit semantics. The architecture should decide: either reject chained comparisons at parse time, or document the left-to-right evaluation as intentional.

20. **Comparison operators accept references without type-checking** (score: 4): The evaluator's binary case checks `typeof left.value !== "number"` for all operators including comparisons, which correctly rejects references. However, the error message says "Arithmetic operations require numeric operands" — misleading for comparison operators. The error message should distinguish arithmetic from comparison contexts, or use a generic phrasing like "Operands must be numeric values".

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks. The recursion-depth limit is the most urgent because stack overflow crashes the process rather than producing a diagnostic.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use the proper parser and evaluator.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes behind the same AST seam.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. ~~**Fix environment propagation in unary evaluation**~~ (resolved): Fixed. All recursive calls now propagate the current environment explicitly. Default parameters removed from internal functions.

2. ~~**Break mutual recursion in the evaluator**~~ (resolved): Consolidated into single `evaluateNode` dispatch function. This unblocks splitting the evaluator into multiple files.

3. ~~**Replace `isStartOfExpression` with structural precedence**~~ (resolved): Removed heuristic. Parser now uses structural precedence: `parseUnary` handles prefix operators, `parseTerm` only sees infix `*` when a left operand exists.

4. **Define program environment ownership** (score: 8): Clarify whether programs are pure (each invocation creates a fresh root environment) or whether they can maintain persistent state across invocations. Document the lifecycle: who creates the root environment, when it is discarded, and whether top-level bindings have different visibility rules than block-local ones.

5. ~~**Structured diagnostics**~~ (resolved): `Diagnostic` now includes optional `SourceSpan` (start/end offsets) and `code` fields. Parser and lexer emission sites updated to include spans where available.

6. **Enforce size limits via lint** (score: 7): Extend the ESLint configuration with function-length and file-size rules (e.g., `complexity`, `max-lines`, `max-lines-per-function`) so structural regressions are caught automatically rather than by review.

7. ~~**Thread one depth budget through the pipeline explicitly**~~ (resolved): Depth budget is now mandatory in the parser. Default parameters removed; budget must be passed explicitly.

8. ~~**Rename `OperatorNode` to `OperatorToken`**~~ (resolved): Renamed to `OperatorTokenInterface` to follow naming conventions and avoid AST terminology collision.

9. ~~**Model delimiters and lexing data-driven**~~ (resolved): Lexer now uses lookup tables (`DELIMITER_MAP`, `SINGLE_CHAR_OPERATORS`, `TWO_CHAR_OPERATORS`). Adding new delimiters requires only table entries.

10. ~~**Separate expression and statement types**~~ (resolved): `ExpressionNode` defined as the union of expression-producing nodes. `StatementNode` includes declarations, assignments, and expression nodes. Type hierarchy is acyclic.

11. **Clarify and test reference semantics** (score: 6): Document whether references are pointers (aliasing the variable slot) or values (snapshot at creation). Add tests for: reference after reassignment, nested references (`&&x`), dereferencing non-references, references across block boundaries, chained dereferences (`**&x`), and `&` on undefined variables.

12. **Implement full language features** (score: 5): Add support for functions, control flow (`if`/`while`/`for`), and other Tuff language constructs as defined in the language specification. Each new construct should follow the pattern established by blocks: new token types, parser productions, evaluator cases, and tests. Note: `if`/`else` is now implemented with block support.

13. **Build CLI interface** (score: 4): Create a command-line tool that reads Tuff source from files or stdin and executes it, printing results or formatted diagnostics.

14. **Add comprehensive test coverage for top-level programs** (score: 3): The current test suite covers block-scoped variables but lacks comprehensive tests for top-level programs. Add tests for: multiple top-level declarations, redeclaration behavior, undefined variable references at top level, interaction between top-level and block-scoped bindings, and empty programs.

15. ~~**Enforce binding mutability end-to-end**~~ (resolved): Fully implemented. Binding mutability stored per-binding via `Binding` interface. All write sites check mutability. Tests cover all enforcement paths.

16. **Remove backtracking from dereference-assignment parsing** (score: 7): Restructure `parseStatement` so the `*expr = value` decision is made without speculative parsing. Since reference targets are identifiers only, peek `* identifier =` to commit to `derefAssign`; otherwise fall through to expression parsing. Delete the save/restore-pos logic.

17. **Decide and implement nested-reference semantics** (score: 6): Either restrict `&` to plain variable names (rejecting `&y` where `y` holds a reference) or make `resolveValue`/`variableRef` follow reference chains consistently so `&&x`, `**&y`, and mutation through nested references work. Document the chosen semantics and add tests for each form.

18. ~~**Lex keywords individually**~~ (resolved): Keywords now lexed individually (`let`, `mut`, `&` as separate tokens). Parser combines them. Removed `mutable` flags from token interfaces.

19. ~~**Fix lint error in dereference-assignment parsing**~~ (resolved): Fixed by saving token reference before advancing position. No `any` casts remain.

20. **Decide on chained-comparison semantics** (score: 5): Either reject `a < b < c` at parse time (emit a diagnostic), or document that comparisons evaluate left-to-right and produce 0/1 intermediate results. Add tests for chained forms once the decision is made.

21. **Improve binary-operator error messages** (score: 4): The evaluator's binary case emits "Arithmetic operations require numeric operands" for all non-numeric operand errors, including comparisons. Use context-appropriate messages or a generic phrasing like "Operands must be numeric values".
