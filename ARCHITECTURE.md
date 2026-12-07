# Tuff Architecture

This document describes the ideal architecture for Tuff — a language interpreter written in TypeScript/Bun. It is a reference for where the project is headed, not a record of what has been built.

## Definitions

- **Tuff source**: A string of text written in the Tuff language.
- **Execution**: The process of lexing, parsing, and evaluating Tuff source to produce a result.
- **Token**: The lexical unit produced by the lexer (number literal, operator, delimiter). Tokens carry their source position.
- **AST node**: The syntactic structure produced by the parser. Nodes are plain data; they never contain evaluation logic.
- **Value**: The runtime representation of a Tuff value (currently integers and booleans; future types may include floats, strings, etc.).
- **InternalValue**: The evaluator's internal type union (`number | BooleanValue | Reference`). `BooleanValue` wraps boolean literals to distinguish them from numbers for type-safe comparisons. References are indirection cells that point to a variable slot in a specific environment. They are created by `&name` and resolved by `*expr`.
- **Reference**: A pointer-like structure `{ env: Environment, name: string, mutable: boolean }` that identifies a variable slot by its containing environment and name. References enable aliasing: multiple references can point to the same slot, and mutation through one is visible through another. The `mutable` flag records whether the reference was created with `&mut`; write access (`*r = v`) is permitted only through mutable references.
- **Mutability**: A property of variable bindings and references. A binding declared `let mut x` may be reassigned directly (`x = v`), compound-assigned (`x += v`), or written through a mutable reference (`*r = v`). A binding declared `let x` is immutable: all forms must be rejected. Mutability is enforced at evaluation time against the binding's declaration, not merely against the reference used for the write.
- **Environment**: The runtime mapping from variable names to values. Environments form a chain (parent pointers) to model lexical scoping. Block evaluation creates a child environment; lookups walk the chain until a binding is found or the root is reached.
- **Statement**: A unit of execution inside a block or program — either a variable declaration (`let [mut] x = expr`), an assignment (`x = expr`), a compound assignment (`x += expr`), a dereference assignment (`*expr = value`), an if statement (`if (cond) branch [else branch]`), a while loop (`while (cond) body`), a block, or a bare expression whose value becomes the enclosing scope's result.
- **While loop**: A statement form `while (condition) body` that repeatedly evaluates its body while the condition holds. The condition must evaluate to a boolean (comparison operators produce booleans); numbers are rejected — unlike if conditions, which still accept numbers as truthiness. The body is any statement or block (parsed like if branches). Like if statements, while loops produce no value (they evaluate to 0 internally) and are exempt from the trailing-semicolon requirement. Execution is bounded by an explicit iteration cap so runaway loops terminate with a diagnostic rather than hanging; the cap is a stopgap until a wall-clock execution limit exists (see Potential Problems).
- **Program**: The top-level sequence of statements produced by parsing. A program is evaluated in a root environment; its result is the value of its last statement.
- **Diagnostic**: A structured error that answers four questions: what went wrong, where it happened (source span), why it is an error, and how to fix it.
- **Grouping delimiter**: A matched pair of tokens — `(`…`)` or `{`…`}` — that wraps an expression and overrides precedence. Braces now carry semantic weight (blocks with statements); parentheses remain pure grouping.
- **Reference operator (`&` / `&mut`)**: A prefix unary operator that takes the address of a named variable, producing a `Reference` value. `&mut` marks the resulting reference as writable. Only valid on identifiers (not arbitrary expressions). Taking `&mut` of an immutable binding is an error.
- **Dereference operator (`*`)**: A prefix unary operator that resolves a `Reference` to its underlying value. Errors if applied to a non-reference.
- **Compound assignment (`x += expr`)**: A statement form that reads the current value of a mutable variable, adds the evaluated expression, and writes the result back. Only `+` is supported initially; future operators (`-=`, `*=`, etc.) should follow the same pattern. Compound assignment requires numeric operands and enforces mutability at evaluation time.
- **Dereference assignment (`*expr = value`)**: A statement form that writes through a mutable reference. The target expression must evaluate to a mutable `Reference`; the write updates the referenced slot in its owning environment.

### Invariants

- Execution never throws exceptions; all failures are returned as `Result` values containing diagnostics.
- Lexing, parsing, and evaluation are separate concerns with a strict one-way boundary: each stage consumes the previous stage's output type only.
- All public API functions return `Result` types, never raw values or thrown errors.
- Diagnostics always carry a source location once locations exist; no diagnostic may be emitted without one.
- The evaluator performs no syntax analysis and the parser performs no arithmetic; division/modulo semantics live exclusively in the evaluator.
- Variable bindings are lexically scoped: a block creates a child environment, and bindings made inside a block are invisible outside it. Top-level programs create a root environment whose bindings persist for the duration of program execution.
- **Program environment ownership**: Each invocation of `executeTuff` creates a fresh root environment. Programs are pure with respect to shared state — no bindings persist across invocations. The root environment is created by `evaluateProgram` and discarded when evaluation completes. Top-level bindings have the same visibility rules as block-local bindings: they are accessible within the program and any nested blocks, but invisible outside the program.
- No function pair may be mutually recursive across module boundaries; if two stages need each other, pass the dependency as a parameter.
- The evaluator must not contain mutual recursion between expression evaluation and statement dispatch; this constraint enables future file splitting.
- References are resolved lazily: `&x` captures a pointer to the variable slot, not a snapshot of the value. Mutation through one reference is visible through all references to the same slot.
- The `*` token is context-sensitive: prefix position means dereference, infix position means multiplication. The parser must distinguish these structurally (via precedence levels), not by inspecting adjacent tokens.
- Mutability is enforced at every write site: direct assignment to an immutable binding, compound assignment to an immutable binding, `&mut` on an immutable binding, and `*r = v` through an immutable reference are all errors. The `mutable` flag on a declaration must be stored with the binding and consulted by every assignment path.
- Statement-level disambiguation (e.g., dereference assignment vs. dereference expression, block statement vs. braced grouping expression) must not rely on speculative backtracking over partially parsed subtrees; productions should be structured so the decision is made from token shape alone. Both forms now follow this rule: the dereference-assignment form uses a `* identifier =` peek, and `{` in statement position is unconditionally a block.
- If-else branches parse full expressions via `parseExpression`, meaning the if-else "absorbs" trailing binary operators into its last branch. For example, `if (true) 1 else 2 + 3` parses as `if (true) 1 else (2 + 3)`. This is intentional: if-else is a primary-level expression whose branches have the same precedence as any other expression context. To use an if-else result in arithmetic, parenthesize it: `(if (true) 1 else 2) * 3`.
- There are two distinct if forms. An **if statement** (`if (cond) branch [else branch]` with no `else`, or used in statement position) executes statements and produces no value — using it where a value is expected (e.g., `let x = if (true) 5;`) is a parse error. An **if-else expression** requires an `else` branch and its branches must be expressions or blocks; statement-only branches (bare declarations/assignments) produce a parse diagnostic.
- If statement branches accept any statement (declarations, assignments, compound assignments, dereference assignments), not just expressions or blocks. A bare `let` branch declares its variable in the enclosing scope, unlike `{ let y = 1; }` which scopes it to the block. Because a bare-statement branch is parsed by the same production as top-level statements, a statement branch may itself be an if construct; the dangling-else rule applies inside branches too.
- **Statement separators are not optional**: every statement except a block or an if construct must be followed by `;`. Blocks and if constructs are exempt because their branches are parsed greedily — a following statement simply becomes the next iteration's input (e.g., `... else { x = 2; } x` parses as two statements). Adjacent non-exempt statements (`1 2`, `x = 1 y`) must produce a parse diagnostic, never silently drop the first statement. Known limitation: `if (true) 1 else 2 3` still swallows the `3` into the else branch because branches are parsed as full expressions.
- In statement position, `{` is unconditionally a block statement — there is no speculative backtracking. Braced grouping expressions are not available in statement position; use parentheses for grouping expressions (e.g., `(2 + 3) * 4`).
- **Dangling else**: when an `else` is present, it binds to the nearest preceding `if` that lacks one. `if (c1) if (c2) 1 else 2` parses as `if (c1) (if (c2) 1 else 2)`. This rule must be preserved as nesting deepens; tests should cover nested forms.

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
- **Parser**: Builds an AST from tokens. Produces parse diagnostics for syntax errors. Recursive-descent levels (expression, term, unary, primary) stay inside this module. The top-level `parse` function produces a `ProgramNode` containing a sequence of statements separated by semicolons. Prefix operators (`-`, `&`, `*`) are handled in the unary level; binary operators are handled at their respective precedence levels. The `*` disambiguation (prefix dereference vs. infix multiplication) must be structural, not heuristic. Statement forms (`let`, assignment, compound assignment, dereference assignment, expression) are decided from token shape alone — no speculative backtracking over parsed subtrees.
- **Evaluator**: Walks the AST and computes values. Manages an `Environment` chain for variable bindings, including each binding's mutability. Produces runtime diagnostics for semantic errors (e.g., division by zero, undefined variable, dangling reference, type mismatch on dereference, write through an immutable binding or reference, compound assignment on non-numeric operands). Program evaluation creates a root environment; block evaluation creates a child environment so that bindings are scoped to the block. The evaluator uses an `InternalValue` type (`number | BooleanValue | Reference`) internally and exposes only `number` at the public boundary. The evaluator must avoid mutual recursion between `evaluate` and statement dispatch to enable future file splitting. All recursive calls must propagate the current environment and depth budget explicitly.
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

1. **Integer-only limitation** (score: 5): The implementation handles integer arithmetic only. Supporting floats, strings, and other types will require extending both the parser and evaluator, plus a decision on numeric overflow behavior (JS numbers silently lose precision beyond 2^53; BigInt may be preferable).

2. **No distinction between program-level and block-level scoping** (score: 4): Both `evaluateProgram` and block evaluation create environments, but the semantics are identical. This is fine for now, but as the language grows (e.g., adding global vs. local variables, or module-level exports), the distinction will matter. The architecture should anticipate whether top-level bindings have different visibility rules than block-local ones.

3. **Reference-chain resolution is not unified across reads and writes** (score: 6): `evalRef` flattens nested references at creation time and derives the flattened reference's mutability from the underlying binding, so `let mut x = 1; let y = &mut x; let z = &y; *z = 2; x` correctly evaluates to `2`. However, the flattening logic lives inline in `evalRef`, while `resolveValue` (reads) still chases chains recursively and `evalDerefAssign` (writes) resolves only one level deep via `env.variables.get`. Three code paths implement chain traversal with different shapes, and the flattening in `evalRef` is only one level deep — a binding holding a reference-to-a-reference-to-a-reference is not fully collapsed. Extract a single `resolveChain` helper used by reads, writes, and reference creation, deriving mutability from the underlying binding rather than the intermediate reference. Add tests for mutation through multi-level nested references (three or more hops) in both flag combinations.

4. **Comparison operators lack chained-comparison semantics** (score: 5): The parser's `parseComparison` loop allows chaining (`1 < 2 < 3` parses as `(1 < 2) < 3`). Comparisons now evaluate to booleans, so chaining `bool < number` fails with "Cannot compare boolean with number" rather than silently producing a misleading result. Most languages either forbid chaining or define explicit semantics. The architecture should decide: either reject chained comparisons at parse time with a clearer diagnostic, or document the behavior.

5. **The while-loop iteration cap is a magic constant coupled to the depth budget** (score: 6): `evalWhile` bounds iterations at `MAX_DEPTH * MAX_DEPTH` (40,000) purely to avoid exhausting the shared depth counter — the comment says so explicitly. This conflates two unrelated resources (nesting depth vs. total work), makes legitimate long-running loops fail arbitrarily, and gives no wall-clock protection against a body that is expensive per iteration. Introduce an explicit execution-budget concept in `depth.ts` (or a new `budget.ts`): a separate iteration/work counter distinct from the nesting-depth counter, with a named, documented limit. Long-term this should become a wall-clock or instruction-count limit so any future construct (`for`, function calls, recursion) inherits the same protection instead of each inventing its own guard.

6. **If conditions and while conditions disagree on truthiness** (score: 4): `evalIfStatement`/`evalIfElse` accept numbers as truthy/falsy ("must be a boolean or number"), while `evalWhile` requires a strict boolean. Two control-flow constructs shipped in adjacent commits with different condition rules is an inconsistency users will trip over. Decide one rule — the direction of travel (comparisons producing booleans) suggests tightening if conditions to booleans only — and apply it uniformly, updating the affected tests.

7. **Comparison error messages are context-specific but incomplete** (score: 3): `evalComparison` distinguishes boolean-vs-number comparisons ("Cannot compare boolean with number") from ordering comparisons ("Ordering comparisons require numeric operands"), and `evalArithmetic` uses "Arithmetic operations require numeric operands". Remaining gap: equality comparisons (`==`, `!=`) between a reference and anything silently succeed via identity comparison instead of erroring or dereferencing. Decide whether `==` on references compares slots or values, and emit a diagnostic for the undecided cases.

8. **Silent statement loss from optional separators** (score 8 → partially mitigated, residual score 6): `parse` treats blocks and if constructs (both `ifStatement` and `ifElse`) as not requiring a trailing semicolon, and `parseBlock` breaks on `}` without one. When a non-block statement is followed by another statement with no separator (e.g., `if (true) 1 2`), the first statement is silently discarded and the second becomes the program result. The if-else exemption widens the hole: because `parseIfElse` parses branches via `parseStatement`/`parseBranch`, the alternate branch swallows a following expression — `if (true) 1 else 2 3` evaluates to `3`, dropping the entire if-else. Missing separators must be a parse error, not a silent drop. Progress since the last review: the block-statement backtracking has been removed, so `{` in statement position is unconditionally a block and the parser can now require `;` after every non-block, non-if statement and reject adjacency outright. The exemption should then be narrowed to exactly what the dangling-else rule needs: allow `else` to follow an if construct directly, but never allow a statement to follow a completed if construct without `;`. Add tests for adjacent statements at top level, inside blocks, and after if-else alternates.

## Security

- **Input validation**: All user-provided source must be validated before execution. Never execute untrusted code without sandboxing.
- **Resource limits**: Impose limits on input size, recursion depth, and execution time to prevent denial-of-service attacks. The recursion-depth limit is the most urgent because stack overflow crashes the process rather than producing a diagnostic. Note that the while-loop iteration cap is not a substitute for an execution-time limit: a loop body can be arbitrarily expensive per iteration, and a tight loop can still burn seconds before hitting the cap. A wall-clock or instruction-count budget must eventually cover all unbounded constructs.
- **No eval/Function**: Never use `eval()` or `new Function()` to execute Tuff code. Use the proper parser and evaluator.

## Performance

- **Parsing**: Tokenization and parsing are O(n) in source length. Large inputs may be slow; consider streaming or incremental parsing if needed.
- **Evaluation**: Tree-walking evaluation is simple but not optimal. If performance becomes critical, consider bytecode compilation or optimization passes behind the same AST seam.
- **Memory**: AST nodes allocate heap memory. For very large programs, consider object pooling or arena allocation.

## Future Work

1. **Implement full language features** (score: 5): Add support for functions, remaining control flow (`for`), and other Tuff language constructs as defined in the language specification. Each new construct should follow the pattern established by blocks: new token types, parser productions, evaluator cases, and tests. Note: `if` is implemented as two forms — an if statement (no `else`, statement branches, no value) and an if-else expression (requires `else`, expression/block branches). `while` loops are implemented (`while (cond) body`, boolean-only condition, any-statement body, no value). Comparison operators evaluate to booleans. Compound assignment is implemented for all five arithmetic operators (`+=`, `-=`, `*=`, `/=`, `%=`); mutability is enforced on each form. When adding `for` or functions, reuse the shared execution-budget mechanism (Potential Problems #7) rather than per-construct guards.

2. **Build CLI interface** (score: 4): Create a command-line tool that reads Tuff source from files or stdin and executes it, printing results or formatted diagnostics.

3. **Add comprehensive test coverage for top-level programs** (score: 3): The current test suite covers block-scoped variables but lacks comprehensive tests for top-level programs. Add tests for: multiple top-level declarations, redeclaration behavior, undefined variable references at top level, interaction between top-level and block-scoped bindings, and empty programs.

4. **Unify reference-chain resolution for reads and writes** (score: 6): `evalRef` flattens nested references at creation time with inline logic, while `resolveValue` (reads) and `evalDerefAssign` (writes) resolve chains differently. Extract one `resolveChain` helper used by all three paths, deriving mutability from the underlying binding rather than the intermediate reference. Test mutation through multi-level nested references (three or more hops) in both flag combinations.

5. **Reject missing statement separators** (score: 8): Emit a parse diagnostic when a statement that requires `;` (anything except blocks and if constructs) is followed directly by another statement. Today `if (true) 1 2` silently evaluates to `2`, and — worse — `if (true) 1 else 2 3` silently evaluates to `3` because the if-else alternate branch swallows the trailing expression. Narrow the no-semicolon exemption so it only covers the dangling-else junction (`else` immediately after an if construct), then require `;` after every other statement. Add tests for adjacent statements at top level, inside blocks, and after if-else alternates.

6. **Decide on chained-comparison semantics** (score: 5): Comparisons now evaluate to booleans, so `a < b < c` fails at evaluation with a type diagnostic instead of silently computing a wrong answer. Decide whether to reject chained comparisons at parse time with a dedicated diagnostic, or keep the current runtime type error. Add tests for chained forms once the decision is made.

7. **Reduce function complexity in hot spots** (score: 6): ESLint currently reports warnings: `tokenize` (complexity 32), `parseStatement` (complexity 33 — the new `while` branch pushed it further), and the test-suite arrow function (266 lines). Split `tokenize` into per-category scanners (numbers, operators, keywords/identifiers) driven by tables — the keyword chain (`let`/`mut`/`if`/`else`/`while`/`true`/`false`) should become a keyword map, exactly like `DELIMITER_MAP`; split `parseStatement` into `parseDeclaration`, `parseAssignment`, `parseIfStatement`, `parseWhileStatement`, `parseExpressionStatement` helpers. Then gate CI with `eslint --max-warnings 0` so regressions fail the build.

8. **Split the test suite per module** (score: 4): `index.test.ts` holds all 50 tests in one 266-line closure. As modules split, move tests alongside them (`parser/lexer.test.ts`, `parser/parser.test.ts`, `evaluator/evaluator.test.ts`) keeping `index.test.ts` for end-to-end `executeTuff` cases only.

9. **Attach spans to every diagnostic** (score: 7): The lexer attaches spans, but most parser and evaluator diagnostics are message-only (`{ message: "..." }`). The `Diagnostic.span` field exists and the invariant says no diagnostic may be emitted without one. Thread token positions through parser errors (several already use `errorAtCurrent`; `tooDeepError` and end-of-input errors do not) and record declaration/reference sites in the AST so evaluator errors (undefined variable, immutability violations, dangling references) can point at their source. This also unblocks structured error codes: once every diagnostic has a span, add a `code` enum (e.g., `E0001 undefined-variable`) so tooling can branch programmatically instead of matching message strings.
