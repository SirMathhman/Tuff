# Tuff Architecture

## Definitions

- **Tuff source**: a string of text that the interpreter accepts as input.
- **Token**: a positioned unit of source produced by the lexer (`INT`, `IDENT`, `LET`, `MUT`, `PLUS`, `MINUS`, `MULTIPLY`, `DIVIDE`, `EQ`, `SEMICOLON`, `LPAREN`, `RPAREN`, `LBRACE`, `RBRACE`, `EOF`).
- **Identifier**: a run of letters, digits, and underscores that does not start with a digit. The words `let` and `mut` are lexed as the `LET` and `MUT` keywords; every other identifier is an `IDENT`.
- **Mutability**: a property of a binding, not of a name. A binding created by `let` is immutable; one created by `let mut` may be reassigned. Mutability travels with the binding through redeclaration: `let x = 1; let mut x = 2;` yields a mutable binding.
- **Grouping delimiter**: a matched pair of tokens that delimit a sub-expression (`( )` and `{ }`). Both pairs are interchangeable; the parser validates that a closer matches its opener.
- **Block**: the AST node for a `{ }`-delimited group of statements followed by an optional trailing expression. A block is itself an expression: its value is the trailing expression, or the last binding when there is none. The parsed program has exactly this shape — the top level is a block without delimiters.
- **Environment**: the mapping from variable names to bindings during evaluation. A binding carries a value and its mutability flag. The environment is threaded through the evaluator so references and assignments resolve against the bindings in scope.
- **Precedence level**: a rank at which operators bind. Operators at the same level are left-associative; a higher level binds tighter than a lower one (e.g. `*` binds tighter than `+`).
- **Result monad**: the project's error-handling convention. Every fallible operation returns `Result<T, E>`; `throw` is banned by lint.
- **Structured diagnostic**: an error value that identifies _what_ failed, _where_ in the source it occurred, _why_ it is an error, and _what the caller can do_ to fix it.

## Structure

The package is a small interpreter built as a strict one-way pipeline. Each stage owns one transformation and knows nothing about the stages after it:

```
src/index.ts          <- public API (re-exports only; no logic)
  +-- src/interpreter.ts   <- orchestration: source -> Result<number>
       +-- src/lexer.ts    <- source string -> positioned Token[]
       +-- src/parser.ts   <- Token[] -> Program (recursive descent)
       +-- src/evaluator.ts <- Program + environment -> number
       +-- src/ast.ts      <- AST node type definitions (leaf)
       +-- src/errors.ts   <- structured diagnostics + formatter (leaf)
       +-- src/result.ts   <- Result monad type (leaf)
test/index.test.ts    <- behavior tests for the public API
scripts/check-file-limit.mjs <- maintenance script enforcing the file-count limit
```

**File layout:** source modules live in `src/`, tests in `test/`, and maintenance scripts in `scripts/`. A hard limit of 10 non-hidden files per directory is enforced by `scripts/check-file-limit.mjs`, which runs as part of `npm run lint`; adding an eleventh file to any directory fails the build until the code is reorganized.

**Dependency direction:** `index -> interpreter -> {lexer, parser, evaluator, ast, errors, result}`. No module may import from a module that imports it (no cycles). `ast.ts`, `errors.ts`, and `result.ts` are leaf modules; they import nothing from the package. The evaluator depends only on `ast`, `errors`, and `result` — never on the lexer or parser — so each pipeline stage stays independently testable.

### Module responsibilities

| Module           | Responsibility                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`       | Re-export the public surface (`interpretTuff`, `lex`, `parse`, `Result`, the AST and diagnostic types). No logic.                                                                     |
| `interpreter.ts` | Orchestrate lex -> parse -> evaluate. The only module that calls all three.                                                                                                           |
| `lexer.ts`       | Convert raw source into a flat, positioned token array. Identifiers are letters/digits/underscores not starting with a digit; `let` and `mut` are keywords. Report the first invalid character. |
| `parser.ts`      | Consume tokens and build a `Program` via recursive descent: let and assignment statements, one function per precedence level, and shared program-body parsing for top-level source and block bodies. |
| `evaluator.ts`   | Walk a parsed `Program` with a threaded environment and compute its value. Enforce mutability on assignment. Report structured `eval` diagnostics. Depends only on `ast`, `errors`, and `result`. |
| `ast.ts`         | Define AST node types: expressions form a tree of literals, operators, variable references, assignments, and blocks; programs are statement lists plus an optional tail. Pure type definitions. |
| `errors.ts`      | Define the structured diagnostic union and its user-facing formatter.                                                                                                                 |
| `result.ts`      | Define the `Result<T, E>` monad type used by every fallible stage. Pure type definitions.                                                                                             |

### The AST is a tree, not a flat list

The ideal AST represents an expression as a tree whose shape encodes operator precedence and scope:

```
Expression   = IntLiteral | BinaryOp | UnaryOp | VarRef | AssignExpression | Block
IntLiteral   = { kind: "int"; value: number }
BinaryOp     = { kind: "binop"; op: BinOp; left: Expression; right: Expression; position: number }
UnaryOp      = { kind: "unary"; op: "-"; operand: Expression; position: number }
VarRef       = { kind: "var"; name: string; position: number }
AssignExpression = { kind: "assign"; target: VarRef; value: Expression; position: number }
Block        = { kind: "block"; statements: Statement[]; tail: Expression | null; position: number }
Statement    = LetStatement | AssignExpression
LetStatement = { kind: "let"; name: string; mutable: boolean; initializer: Expression; position: number }
Program      = { statements: Statement[]; tail: Expression | null }
```

`AssignExpression` appears in the `Expression` union because its evaluation is a value-carrying operation (it yields the assigned value), but the grammar produces it only as a statement — there is no semicolon-less `x = 1` expression form. The evaluator handles both entry points through one shared rule, so the asymmetry costs nothing; if an expression-level assignment is ever added, only the parser changes.

A flat `Term[]` (a list of `{ op, value }`) is a degenerate case that only works when every operator shares one precedence level. The moment the grammar gains a second level (`*`/`/`), a flat list cannot express that `2 + 3 * 4` groups as `2 + (3 * 4)`. The tree expresses grouping structurally, so adding an operator never changes the node shape — only the parser rules and the evaluator's dispatch.

**A program is a block without delimiters.** The top-level grammar (`stmt* expr?`) and the body of a `{ }` block are the same production. The parser therefore has one shared `parseProgram` rule used in both places, and the evaluator has one shared `evaluateProgram` that executes statements in order and returns the tail's value (or the last statement's value). A `Block` node is just a delimited `Program`. This keeps scoping rules in exactly one place: a block's bindings are visible to its tail and to later statements, and nothing else.

**Statements are disambiguated by one token of lookahead.** `parseProgram` distinguishes the two statement kinds by peeking one token ahead: `LET` starts a let statement; `IDENT` followed by `EQ` starts an assignment; anything else ends the statement loop and begins the trailing expression. One token of lookahead is sufficient because the two statement heads never overlap. If a future statement kind also starts with `IDENT`, the lookahead must grow or the grammar must be restructured — flag any such addition as a design decision, not a mechanical extension.

### The parser is recursive descent, one function per level

The ideal parser has one function per precedence level, each calling the next tighter level:

```
parseProgram      -> parse stmt* expr? (shared by top level and block bodies; stops at EOF / ')' / '}')
parseLetStatement -> 'let' ['mut'] IDENT '=' expression ';'
parseAssignStatement -> IDENT '=' expression ';'
parseExpression   -> parse additive level (left-assoc + / -), folding parseTerm
parseTerm         -> parse multiplicative level (left-assoc * /), folding parseFactor
parseFactor       -> parse INT | IDENT | '-' factor | a grouped parseExpression delimited by `( )` or a block
```

Grouping accepts either delimiter pair. The parser validates that each closer matches its opener — `)` closes `(`, `}` closes `{` — so `( 2 + 3 }` is rejected rather than silently accepted. Adding a third delimiter pair is a few new lexer tokens plus a branch in `parseFactor`.

This is the industry-standard structure for a small interpreter. It generalizes cleanly: a new operator at an existing level is a new token plus a new case in that level's loop; a new precedence level is a new function between two existing ones. The mutual recursion is local to `parser.ts` and bounded by grammar depth, so it does not create cross-file cycles. If the parser ever must be split across files, pass the tighter-level function as a parameter rather than importing it, to keep the dependency direction one-way.

### Evaluation is its own module

Evaluation lives in `evaluator.ts`, separate from the lex → parse orchestration in `interpreter.ts`. The evaluator walks the AST with an explicit environment parameter (`Map<string, Binding>`, where a binding carries a value and its mutability flag) threaded through every call, so future state (closures, functions) extends the binding type without reshaping the call chain. It reports structured `eval` diagnostics for division by zero, undefined variables, and assignment to immutable or undefined targets, each positioned at the offending node.

**Mutability is enforced at evaluation time.** A `let` statement binds with its own `mutable` flag; redeclaration replaces the binding wholesale, so the new flag wins. An assignment first evaluates its right-hand side, then checks that the target is defined and mutable before writing — the check happens after the RHS, so `x = 1 / 0` reports the division error, not the mutability one. This ordering matches most languages (the RHS is committed to before the store).

## Potential Problems

- **Grouping delimiters are interchangeable but unscoped.** `( { 1 } )` parses because each closer only needs to match its own opener, not the nesting order. Acceptable while grouping is the only use of the delimiters; if braces ever gain a distinct meaning beyond blocks (object literals, map literals), the parser must track a delimiter stack instead of matching openers to closers pairwise.
- **Name resolution and mutability checks happen at evaluation time.** Undefined variables and assignments to immutable or undefined targets surface as `eval` diagnostics rather than `parse`/validation diagnostics. This is acceptable while the language has no functions (every reference's scope and every binding's mutability are statically decidable from the AST alone); once closures exist, a dedicated name-resolution pass between parse and evaluate becomes necessary, and these errors should move there.
- **The assignment check is duplicated inside the evaluator.** The "defined and mutable" rule for an assignment target is written twice in `evaluator.ts` — once for the statement form and once for the `assign` expression kind. They must stay in sync; consolidating them into one helper is the obvious cleanup if either branch ever changes.
- **Shadowing and redefinition are silently allowed.** `let x = 1; let x = 2; x` binds twice and uses the second binding; a block can shadow an outer name. Deliberate for now (like most languages' block scoping), but worth a lint-style warning before the language grows further.
- **The empty-program diagnostic points at position 0.** `interpretTuff("")` reports "empty program has no value" at position 0, which is correct but imprecise for whitespace-only input; a future validation stage can point at the true end of source.
- **Keywords collide with identifiers.** `let` and `mut` are the only keywords, but neither can be used as a variable name (`let mut = 1` is a parse error). If more keywords are added, the lexer's keyword table must stay in sync with the parser's expectations.

## Security

- The interpreter operates on untrusted string input. The lexer rejects any input that does not match the grammar; it never evaluates arbitrary code.
- No `eval`, `Function`, or dynamic code execution. The parser builds a data structure (AST); the evaluator walks it.
- Integer overflow: `Number` is a 64-bit float. Acceptable for a calculator-style tool; if Tuff ever needs arbitrary-precision integers, switch to `BigInt` at the lexer boundary.
- Unbounded input: the lexer and parser are both single-pass O(n). A pathologically long source is bounded only by memory; if Tuff is ever exposed to untrusted bulk input, cap source length at the `interpretTuff` boundary.

## Performance

- The interpreter is called on short strings (a few characters to a few hundred). No performance concern at this scale.
- The lexer's single-pass scan, the parser's recursive-descent walk, and the evaluator's tree walk are all O(n) in source length. No optimization is needed until profiling shows otherwise.

## Future Work

1. **Introduce a validation stage between parse and evaluate.** With variables and assignment in place, this is the next structural step: a `validate.ts` pass that walks the AST with the same environment shape the evaluator uses, resolving every `VarRef` and every assignment target against the statements in scope. It turns undefined-variable and non-mutable-assignment errors from `eval` diagnostics into `validate` diagnostics (with the same position data), catches forward references (`x + 1; let x = 1`), and gives the language a home for future checks (duplicate bindings, unused names) without touching the evaluator.
2. **Add function definitions and calls** (`fn name(args) { ... }`), extending the binding's value from a plain number to a value type that can carry closures. The environment parameter threaded through the evaluator exists precisely so this change is additive.
3. **Track a delimiter stack in the parser** if braces ever gain a second meaning (object/map literals), replacing pairwise opener→closer matching.
4. **Cap source length at the `interpretTuff` boundary** for untrusted bulk input.
5. **Consider `BigInt` at the lexer boundary** if Tuff ever needs arbitrary-precision integers; today's `Number` values are 64-bit floats.
