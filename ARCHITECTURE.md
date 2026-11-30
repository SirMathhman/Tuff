# Tuff Architecture

## Definitions

- **Tuff source**: a string of text that the interpreter accepts as input.
- **Token**: a positioned unit of source produced by the lexer (`INT`, `IDENT`, `LET`, `MUT`, `IF`, `ELSE`, `TRUE`, `FALSE`, `PLUS`, `MINUS`, `MULTIPLY`, `DIVIDE`, `PLUS_EQ`, `MINUS_EQ`, `MULTIPLY_EQ`, `DIVIDE_EQ`, `LOGICAL_OR`, `LOGICAL_AND`, `NOT`, `LT`, `LTE`, `GT`, `GTE`, `EQEQ`, `NEQ`, `EQ`, `SEMICOLON`, `LPAREN`, `RPAREN`, `LBRACE`, `RBRACE`, `EOF`). Multi-character operators are lexed with one character of lookahead: `||`, `&&`, `<=`, `>=`, `==`, `!=`, `+=`, `-=`, `*=`, `/=`; a lone `<`, `>`, `|`, or `&` is a lex error, while a lone `!` is the `NOT` token.
- **Identifier**: a run of letters, digits, and underscores that does not start with a digit. The words `let`, `mut`, `if`, `else`, `true`, and `false` are lexed as the `LET`, `MUT`, `IF`, `ELSE`, `TRUE`, and `FALSE` keywords; every other identifier is an `IDENT`.
- **Mutability**: a property of a binding, not of a name. A binding created by `let` is immutable; one created by `let mut` may be reassigned. Mutability travels with the binding through redeclaration: `let x = 1; let mut x = 2;` yields a mutable binding.
- **Grouping delimiter**: a matched pair of tokens that delimit a sub-expression (`( )` and `{ }`). Both pairs are interchangeable; the parser validates that a closer matches its opener.
- **Block**: the AST node for a `{ }`-delimited group of statements followed by an optional trailing expression. A block is both an expression and a statement: its value is the trailing expression, or the last binding when there is none. In statement position, a block is a statement when there is nothing between its final `;` and the closing `}` (its body ends in `;}`); otherwise it remains an expression. The parsed program has exactly this shape — the top level is a block without delimiters.
- **Value type**: the primitive types Tuff distinguishes at runtime: `int` and `bool`. Booleans evaluate to 1 and 0 but never participate in arithmetic; only the logical operators (`||`, `&&`, `!`) accept them, and they accept nothing else. Comparisons yield booleans: ordering comparisons (`<`, `<=`, `>`, `>=`) take integers on both sides, while equality comparisons (`==`, `!=`) take two values of the same type — mixing an integer and a boolean is a type mismatch. A value's type travels with it through bindings and block boundaries.
- **Environment**: the mapping from variable names to bindings during evaluation. A binding carries a value and its mutability flag; the value's type is tracked statically by the validator, not at runtime. The environment is threaded through the evaluator so references and assignments resolve against the bindings in scope.
- **Validation stage**: the pass between parse and evaluate that walks the AST without executing anything, resolving every variable reference and assignment target against the bindings in scope and inferring every expression's type. Name-related and type-related errors surface here as `validate` diagnostics, before any arithmetic runs.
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
       +-- src/validate.ts <- Program -> Program (name resolution + type inference, no execution)
       +-- src/evaluator.ts <- Program + environment -> number
       +-- src/ast.ts      <- AST node type definitions (leaf)
       +-- src/errors.ts   <- structured diagnostics + formatter (leaf)
       +-- src/result.ts   <- Result monad type (leaf)
test/index.test.ts    <- behavior tests for the public API
scripts/check-file-limit.mjs <- maintenance script enforcing the file-count limit
```

**File layout:** source modules live in `src/`, tests in `test/`, and maintenance scripts in `scripts/`. A hard limit of 10 non-hidden files per directory is enforced by `scripts/check-file-limit.mjs`, which runs as part of `npm run lint`; adding an eleventh file to any directory fails the build until the code is reorganized.

**Dependency direction:** `index -> interpreter -> {lexer, parser, validate, evaluator, ast, errors, result}`. No module may import from a module that imports it (no cycles). `ast.ts`, `errors.ts`, and `result.ts` are leaf modules; they import nothing from the package. The validator and the evaluator both depend only on `ast`, `errors`, and `result` — neither on the lexer or parser — so each pipeline stage stays independently testable.

### Module responsibilities

| Module           | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`       | Re-export the public surface (`interpretTuff`, `lex`, `parse`, `Result`, the AST and diagnostic types). No logic.                                                                                                                                                                                                                                                                                                                      |
| `interpreter.ts` | Orchestrate lex -> parse -> validate -> evaluate. The only module that calls all four.                                                                                                                                                                                                                                                                                                                                                 |
| `lexer.ts`       | Convert raw source into a flat, positioned token array. Identifiers are letters/digits/underscores not starting with a digit; `let`, `mut`, `true`, and `false` are keywords; multi-character operators (`\|\|`, `&&`, `<=`, `>=`, `==`, `!=`, `+=`, `-=`, `*=`, `/=`) are lexed with one character of lookahead, a lone `!` is the `NOT` token, and a lone `\|`, `&`, `<`, or `>` is a lex error. Report the first invalid character. |
| `parser.ts`      | Consume tokens and build a `Program` via recursive descent: let, assignment, block, and if statements, one function per precedence level (logical-or/and lowest, then relational, then unary-not, then additive, then multiplicative), and shared program-body parsing for top-level source and block bodies.                                                                                                                          |
| `validate.ts`    | Walk a parsed `Program` without executing anything: resolve every variable reference and assignment target against the bindings in scope, infer each expression's type, and enforce every type rule statically. Report structured `validate` diagnostics. Depends only on `ast`, `errors`, and `result`.                                                                                                                               |
| `evaluator.ts`   | Walk a validated `Program` with a threaded environment and compute its value. Type rules are enforced statically by the validator; the evaluator reports only runtime failures such as division by zero. Depends only on `ast`, `errors`, and `result`.                                                                                                                                                                                |
| `ast.ts`         | Define AST node types: expressions form a tree of literals, operators, variable references, assignments, and blocks; programs are statement lists plus an optional tail. Pure type definitions.                                                                                                                                                                                                                                        |
| `errors.ts`      | Define the structured diagnostic union and its user-facing formatter.                                                                                                                                                                                                                                                                                                                                                                  |
| `result.ts`      | Define the `Result<T, E>` monad type used by every fallible stage. Pure type definitions.                                                                                                                                                                                                                                                                                                                                              |

### The AST is a tree, not a flat list

The ideal AST represents an expression as a tree whose shape encodes operator precedence and scope:

```
Expression   = IntLiteral | BoolLiteral | BinaryOp | Comparison | LogicalOr | LogicalAnd | UnaryOp | IfExpression | VarRef | AssignExpression | Block
IntLiteral   = { kind: "int"; value: number }
BoolLiteral  = { kind: "bool"; value: boolean; position: number }
BinaryOp     = { kind: "binop"; op: BinOp; left: Expression; right: Expression; position: number }
Comparison   = { kind: "comparison"; op: CompOp; left: Expression; right: Expression; position: number }
LogicalOr    = { kind: "logical_or"; left: Expression; right: Expression; position: number }
LogicalAnd   = { kind: "logical_and"; left: Expression; right: Expression; position: number }
UnaryOp      = { kind: "unary"; op: "-" | "!"; operand: Expression; position: number }
IfExpression = { kind: "if"; condition: Expression; thenBranch: Expression; elseBranch: Expression | null; position: number }
VarRef       = { kind: "var"; name: string; position: number }
AssignExpression = { kind: "assign"; target: VarRef; value: Expression; position: number }
Block        = { kind: "block"; statements: Statement[]; tail: Expression | null; position: number }
Statement    = LetStatement | AssignExpression | Block | IfExpression
LetStatement = { kind: "let"; name: string; mutable: boolean; initializer: Expression; position: number }
Program      = { statements: Statement[]; tail: Expression | null }
```

`LogicalOr` and `LogicalAnd` are distinct node kinds rather than `BinOp` cases because their semantics differ from arithmetic in two ways: both operands must be booleans (an integer operand is a type mismatch, mirroring how arithmetic rejects booleans), and evaluation short-circuits — `||` skips the right side when the left is true, `&&` skips it when the left is false. Keeping them separate nodes keeps the evaluator's dispatch honest about which rules apply to which operator.

`UnaryOp` carries either `-` (arithmetic negation, integer operand) or `!` (logical not, boolean operand). The two operators share one node kind because they share shape (one operand, one result) and differ only in the type rule the validator enforces per operator; the evaluator maps `!` over 1/0 values.

`Comparison` is likewise a distinct node kind rather than a `BinOp` case because its type rule differs from arithmetic: ordering comparisons take integers on both sides, equality comparisons take two values of the same type, and the result is always a boolean. The rule is enforced statically by the validator (`checkComparison`); the evaluator only computes the numeric result. Comparisons are left-associative like every other level, so `1 < 2 < 3` parses as `(1 < 2) < 3` and fails validation with a type mismatch — chaining is not a language feature.

`IfExpression` is a distinct node kind because it is the first construct whose evaluation depends on a value: the condition is evaluated, and then exactly one branch is. It sits at factor precedence (tightest), so `1 + if (c) 2 else 3` groups as `1 + (if (c) 2 else 3)` and `if (c) 1 else 2 * 3` groups as `if (c) 1 else (2 * 3)`. Its type rule is the first that relates two sub-expressions to each other rather than to a fixed expected type: the condition must be a boolean, and the two branches must share a type; the expression's type is that shared branch type. In if-statement form the `elseBranch` field is `null` (a missing else branch), which the parser produces only in statement position — for a block then-branch (self-delimiting) or for an expression then-branch terminated by a `;`. Like the short-circuiting logical operators, the validator walks every present sub-expression unconditionally (a name error in the dead branch is still reported), while the evaluator evaluates only the chosen branch — so `if (true) 1 else 1 / 0` succeeds.

`AssignExpression` appears in the `Expression` union because its evaluation is a value-carrying operation (it yields the assigned value). The grammar produces it at factor precedence (`IDENT '=' expression`), so `x = 1` is an expression wherever an expression is allowed — including as an else-less if-statement's then branch (`if (false) x = 1;`). Compound assignments (`+=`, `-=`) remain statement-only: they desugar into an `AssignExpression` whose value is a binary op, and the parser does not parse them at factor level. The evaluator handles both entry points through one shared rule, so the asymmetry costs nothing.

**Compound assignments desugar at parse time; they have no AST node of their own.** `x op= e` (`op` ∈ `+ - * /`) is rewritten by `parseAssignStatement` into the existing `AssignExpression` whose value is a `BinaryOp` with a fresh `VarRef` of the target on the left: `x += e` becomes `x = x + e`. No new node kind, no new validator or evaluator case — every existing rule (defined-and-mutable target, operand types, division by zero) applies unchanged, and each diagnostic lands where the desugared tree places it: the target check at the target's position, an operand type mismatch at the operator's position, division by zero at the operator's position. If compound operators ever need semantics that differ from the desugaring (e.g. evaluating the target once for side-effectful targets), that is the moment to introduce a dedicated node.

A flat `Term[]` (a list of `{ op, value }`) is a degenerate case that only works when every operator shares one precedence level. The moment the grammar gains a second level (`*`/`/`), a flat list cannot express that `2 + 3 * 4` groups as `2 + (3 * 4)`. The tree expresses grouping structurally, so adding an operator never changes the node shape — only the parser rules and the evaluator's dispatch.

**A program is a block without delimiters.** The top-level grammar (`stmt* expr?`) and the body of a `{ }` block are the same production. The parser therefore has one shared `parseProgram` rule used in both places, and the evaluator has one shared `evaluateProgram` that executes statements in order and returns the tail's value (or the last statement's value). A `Block` node is just a delimited `Program`. This keeps scoping rules in exactly one place: a block's bindings are visible to its tail and to later statements, and nothing else.

**Statements are disambiguated by lookahead.** `parseProgram` distinguishes the statement kinds by peeking ahead: `LET` starts a let statement; `IDENT` followed by `EQ` or a compound-assignment token (`+=`, `-=`, `*=`, `/=`) starts an assignment (a bare `x = 1` could equally be parsed as a factor-level assignment expression, but the statement form wins in statement position); `LBRACE` starts a block statement when there is nothing between the block's final `;` and its closing `}` (the token immediately before the matching `}` is a semicolon), found by scanning forward while tracking brace depth; `IF` starts an if-statement; anything else ends the statement loop and begins the trailing expression. A block whose body has a trailing expression stays an expression, so `{ 2 + 3 } * 4` still multiplies. An `if` is consumed as a statement whenever it appears in statement position, but whether it _behaves_ as a statement or an expression is decided later by branch shape (see below). If a future statement kind also starts with `IDENT`, the lookahead must grow or the grammar must be restructured — flag any such addition as a design decision, not a mechanical extension.

**An if is a statement or an expression by branch shape (Rust-style).** The parser always consumes an `if` in statement position as a statement, so a following expression becomes the program's tail. Validation then decides its semantics from the branches: when the then branch is a block and the else branch is absent or a block, it is an **if-statement** — each branch is a statement body, so neither needs to produce a value nor share a type (`let mut x = 0; if (true) { x = 1; } else { x = 2; } x` works). An if-statement may omit the else branch entirely (`let mut x = 0; if (false) { x = 1; } x` works); the parser permits this only in statement position, and only when the then branch delimits itself — a block then-branch needs nothing after it, while an expression then-branch must be terminated by a `;` (`let mut x = 0; if (false) x = 1; x` works). When the condition is false the evaluator simply produces no value, leaving the previous statement's value intact. When any present branch is a non-block expression, the if is an **if-expression**, validated with the usual rules (boolean condition, matching branch types), so `if (true) 1 else true` still reports a branch-type mismatch — and an if-expression must keep its else branch, because a skipped branch would leave it without a value. This mirrors Rust, where if-statements always have block bodies and if-expressions yield values. The evaluator handles both forms through one shared rule: it evaluates only the chosen branch, and a block branch yields its last statement's value when it has no trailing expression. An else-less if-statement whose condition is false produces no value — the evaluator treats "no branch ran" as a distinct outcome from "a branch produced a value", so the previous statement's value survives. Both if forms run through one internal rule (`evaluateIf`) whose result can mean "no value"; the condition is evaluated in exactly one place, and the statement loop only decides whether to keep the previous value.

### The parser is recursive descent, one function per level

The ideal parser has one function per precedence level, each calling the next tighter level:

```
parseProgram      -> parse stmt* expr? (shared by top level and block bodies; stops at EOF / ')' / '}')
parseLetStatement -> 'let' ['mut'] IDENT '=' expression ';'
parseAssignStatement -> IDENT ('=' | '+=' | '-=' | '*=' | '/=') expression ';'
parseBlock        -> '{' stmt* expr? '}' (a statement when its body ends in ';', otherwise an expression)
parseIfExpression -> 'if' '(' expression ')' expression ['else' expression] (a statement when the then branch is a block and the else branch is absent or a block, or when the then branch is an expression and the else branch is absent; the else branch may be omitted only in statement position — a block then-branch needs nothing after it, an expression then-branch must end with ';')
parseOr           -> parse logical-or level (left-assoc ||), folding parseAnd
parseAnd          -> parse logical-and level (left-assoc &&), folding parseRelational
parseRelational   -> parse relational level (left-assoc < <= > >= == !=), folding parseNot
parseNot          -> parse unary-not level ('!' not | additive)
parseAdditive     -> parse additive level (left-assoc + / -), folding parseTerm
parseTerm         -> parse multiplicative level (left-assoc * /), folding parseFactor
parseFactor       -> parse INT | TRUE | FALSE | IDENT ('=' expression)? | '-' factor | 'if' '(' expression ')' expression ['else' expression] (the else branch is required in expression position) | a grouped parseExpression delimited by `( )` or a block
```

Logical operators sit at the lowest precedence, with `&&` binding tighter than `||`: `a || b && c` parses as `a || (b && c)`, matching C/JS/Rust. Comparisons sit between arithmetic and the logical levels: `1 < 2 + 3` parses as `1 < (2 + 3)`, and `1 < 2 || 3 > 4` parses as `(1 < 2) || (3 > 4)`. Unary not sits between comparisons and arithmetic: `!1 < 2` parses as `(!1) < 2`, and `!(1 < 2)` groups explicitly. Every binary level is left-associative, so `1 < 2 < 3` parses as `(1 < 2) < 3` — a type mismatch at validation, not a chained comparison.

Grouping accepts either delimiter pair. The parser validates that each closer matches its opener — `)` closes `(`, `}` closes `{` — so `( 2 + 3 }` is rejected rather than silently accepted. Adding a third delimiter pair is a few new lexer tokens plus a branch in `parseFactor`.

This is the industry-standard structure for a small interpreter. It generalizes cleanly: a new operator at an existing level is a new token plus a new case in that level's loop; a new precedence level is a new function between two existing ones. The mutual recursion is local to `parser.ts` and bounded by grammar depth, so it does not create cross-file cycles. If the parser ever must be split across files, pass the tighter-level function as a parameter rather than importing it, to keep the dependency direction one-way.

### Validation is its own module

Validation lives in `validate.ts`, between parse and evaluate. It walks the AST with a binding table (`Map<string, BindingInfo>` mapping names to their inferred type and mutability flag) threaded through every call, mirroring the evaluator's execution order so validation sees exactly the names evaluation would see. It resolves every variable reference and every assignment target against the bindings in scope, infers every expression's type, and enforces every type rule statically: arithmetic and unary minus take integers, the logical operators (`||`, `&&`, `!`) take booleans, comparisons follow their per-operator rule, an if-expression takes a boolean condition and two branches of one shared type (an if-statement with a block then branch and an absent or block else branch, or an expression then branch with no else, instead requires only a boolean condition), and an assignment writes a value of the same type into its target. Each diagnostic is positioned at the offending node. It never computes values: `1 / 0` passes validation and fails only when evaluated.

Because name resolution is static, the validator also catches forward references (`x + 1; let x = 1`) that an interpreter-only check would miss. Once closures exist, this pass is where name resolution must live anyway; it is the home for future static checks (duplicate bindings, unused names) without touching the evaluator.

**Validation walks both sides of a short-circuiting operator.** The evaluator never evaluates the right side of `a || b` when `a` is true, but the validator resolves names in both sides unconditionally — `true || abc` fails validation with "undefined variable" before evaluation runs. This is deliberate: static analysis cannot know which branches will execute, and reporting a name error on dead code is still correct (the name is undefined regardless). The same rule extends to if-expressions: the validator checks the condition and both branches even though the evaluator runs only the chosen one. If the language ever gains control flow where a branch is provably unreachable, the validator may skip it — but until then, walk everything.

### Evaluation is its own module

Evaluation lives in `evaluator.ts`, separate from the lex → parse → validate orchestration in `interpreter.ts`. The evaluator walks the AST with an explicit environment parameter (`Map<string, Binding>`, where a binding carries a value and its mutability flag) threaded through every call, so future state (closures, functions) extends the binding type without reshaping the call chain. Because the validator has already enforced every type rule, the evaluator reports only runtime failures — division by zero today — each positioned at the offending node.

**Values carry types, statically.** Every expression has a type inferred by the validator: an integer or a boolean. Booleans evaluate to 1 and 0 but are tracked as `bool`, so arithmetic rejects them (`true + true` is a type mismatch), unary minus rejects them, the logical operators reject non-boolean operands (`1 || true`, `1 && true`, and `!1` are type mismatches), comparisons follow their per-operator rule (`true < 1` and `1 == true` are type mismatches), and an assignment refuses to write a value of one type into a binding of another (`let mut x = 0; x = true` is a type mismatch). All of these surface as `validate` diagnostics before evaluation runs. The public API still returns a plain number; the type tracking is internal to the validator.

**Logical operators short-circuit.** `a || b` evaluates `a` first; when `a` is true, `b` is never evaluated (`true || 1 / 0` succeeds). `a && b` likewise skips `b` when `a` is false (`false && 1 / 0` succeeds). Both results are always booleans. The type-mismatch diagnostic is direction-aware: a bool expected where an int was found reads differently from an int expected where a bool was found, so each error names the rule that was broken.

**An if-expression evaluates only its chosen branch.** The condition is evaluated first; when it is true, only the then branch runs, and when it is false, only the else branch runs (`if (true) 1 else 1 / 0` succeeds). This is the first value-dependent control flow in the language, and it is what makes the validator's unconditional walk of both branches (above) a deliberate divergence from the evaluator's behavior.

**Mutability is enforced at validation time.** A `let` statement binds with its own `mutable` flag; redeclaration replaces the binding wholesale, so the new flag wins. The validator checks that every assignment target is defined and mutable before any code runs. The evaluator re-checks the same rule at store time — the two checks must stay in sync, and consolidating them into one shared helper is the obvious cleanup if either branch ever changes.

## Potential Problems

- **Grouping delimiters are interchangeable but unscoped.** `( { 1 } )` parses because each closer only needs to match its own opener, not the nesting order. Acceptable while grouping is the only use of the delimiters; if braces ever gain a distinct meaning beyond blocks (object literals, map literals), the parser must track a delimiter stack instead of matching openers to closers pairwise.
- **The defined-and-mutable rule is implemented twice.** Once in `validate.ts` (statically) and once in `evaluator.ts` (at store time). The evaluator's copies are defensive: they fire only when a consumer drives `parse` + `evaluateProgram` directly, bypassing `validate`. They must stay in sync with the validator's wording and rules; consolidating them into one shared helper is the obvious cleanup if either branch ever changes.
- **Shadowing and redefinition are silently allowed.** `let x = 1; let x = 2; x` binds twice and uses the second binding; a block can shadow an outer name. Deliberate for now (like most languages' block scoping), but worth a lint-style warning before the language grows further.
- **Blocks do not create a scope.** A block statement's bindings leak into the enclosing body (`{ let a = 1; let b = 2; } a + b` works), because both `validateProgram` and `evaluateProgram` recurse into a block with the same binding table rather than a fresh one. This is deliberate today — it makes block statements useful as grouping without losing names — but it diverges from the block-scoping convention of most languages and from the "visible to its tail and to later statements, and nothing else" reading of the AST section. If block scoping ever becomes a language feature, both passes must switch to a fresh table (or a saved/restored snapshot) at the same time, or validation and evaluation will disagree on which names exist after a block.
- **An empty block expression reports "empty program has no value".** `{ }` used as an expression fails validation with the top-level empty-program diagnostic at position 0, pointing at the start of the source rather than at the block. The block node carries a position; the diagnostic should use it.
- **A mixed-branch if (one block, one non-block) is an if-expression whose block branch must yield a value.** Because any non-block branch forces if-expression mode, `if (c) { x = 1; } else 2` requires the block branch to be a value-producing block expression; a valueless block branch fails with the dedicated "if-expression branch has no value" diagnostic at the block's position. The invariant _in if-expression mode every branch must yield a value_ is enforced in the validator's if-statement path before `validateExpression` runs, so the rule stays visible next to the branch-shape disambiguation rather than buried in the generic empty-program check.
- **The empty-program diagnostic points at position 0.** `interpretTuff("")` reports "empty program has no value" at position 0, which is correct but imprecise for whitespace-only input; the validation stage is the natural home for pointing at the true end of source.
- **Keywords collide with identifiers.** `let`, `mut`, `if`, `else`, `true`, and `false` cannot be used as variable names (`let mut = 1` is a parse error). If more keywords are added, the lexer's keyword table must stay in sync with the parser's expectations.

## Security

- The interpreter operates on untrusted string input. The lexer rejects any input that does not match the grammar; it never evaluates arbitrary code.
- No `eval`, `Function`, or dynamic code execution. The parser builds a data structure (AST); the evaluator walks it.
- Integer overflow: `Number` is a 64-bit float. Acceptable for a calculator-style tool; if Tuff ever needs arbitrary-precision integers, switch to `BigInt` at the lexer boundary.
- Unbounded input: the lexer and parser are both single-pass O(n). A pathologically long source is bounded only by memory; if Tuff is ever exposed to untrusted bulk input, cap source length at the `interpretTuff` boundary.

## Performance

- The interpreter is called on short strings (a few characters to a few hundred). No performance concern at this scale.
- The lexer's single-pass scan, the parser's recursive-descent walk, and the evaluator's tree walk are all O(n) in source length. No optimization is needed until profiling shows otherwise.
- The statement-block lookahead (`isStatementBlock`) scans forward from each `{` to its matching `}` while tracking brace depth, so a run of nested block statements is O(n²) in the number of braces. Irrelevant at Tuff's input scale; revisit only if sources grow large enough for profiling to show it.

## Future Work

1. **Consolidate the defined-and-mutable rule into one shared helper.** The rule (target is declared, mutable, and of the same type as the assigned value) is implemented in `validate.ts` and re-implemented defensively in `evaluator.ts`; the two copies must stay in sync. A single helper in a leaf module (or in `errors.ts`) used by both stages removes the duplication while keeping the evaluator safe for consumers who bypass validation.
2. **Add function definitions and calls** (`fn name(args) { ... }`), extending the binding's value from a plain number to a value type that can carry closures. The environment parameter threaded through the evaluator exists precisely so this change is additive.
3. **Track a delimiter stack in the parser** if braces ever gain a second meaning (object/map literals), replacing pairwise opener→closer matching.
4. **Cap source length at the `interpretTuff` boundary** for untrusted bulk input.
5. **Consider `BigInt` at the lexer boundary** if Tuff ever needs arbitrary-precision integers; today's `Number` values are 64-bit floats.
6. **Point the empty-block diagnostic at the block.** An empty block expression (`{ }`) currently fails with the top-level "empty program has no value" diagnostic at position 0; the block node already carries a position that should be used instead.
7. **Decide block scoping as a language feature.** Today a block shares its enclosing scope (bindings leak out). If block scoping is wanted, switch both `validateProgram` and `evaluateProgram` to a fresh binding table per block in the same change, and update the AST section's scoping sentence accordingly.
8. **Fix the mislabeled diagnostic kind on the empty-block check.** The validator's block-expression path reports "empty program has no value" with `kind: "eval"` even though it is a validation-stage diagnostic; it should be `kind: "validate"` like every other diagnostic produced by `validate.ts`.
