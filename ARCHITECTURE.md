# Tuff Architecture

The ideal architecture: a small, pure, layered interpreter whose failures are structured values, not exceptions or silent coercions.

## Definitions

### Program terms

- **Source**: the text of a Tuff program. Always untrusted.
- **Entry points**: `interpretTuff(source)` runs one program. `interpretTuffModules(entry, sources)` compiles every other source as a module, then runs the program `entry` with those modules visible. They are the only public functions.
- **Module**: a named source text in the map given to `interpretTuffModules`, whose exported record holds the names it marks with `out`. `out` marks only a top-level `let`, and the entry reads an export as `name.x`. A name the module does not mark out is an UndefinedField error. Lookup uses own keys only, so `toString` is not a module unless it is a key. Modules have no import syntax yet, and a module cannot read another module.
- **Value**: a number, a sized integer, a boolean, a one-character string, an array, a record, a reference, a function value, or the Void value. Every object-shaped value carries a `kind` tag, so its variant is read from the tag and never inferred from its properties. A number is a safe integer and is never negative zero. A sized integer has one of eight types (U8, U16, U32, U64, I8, I16, I32, I64), written with its suffix, such as `100U8` or `-5I32`; its value is exact and never equals a plain number. An array's element type is part of its type: `[[1], [2]]` is an array of arrays of numbers, and every element and every assignment must match it. A program evaluates to a number; a boolean result is 1 or 0, a string result is its Unicode code point, a Void result is 0, and a sized integer result is a number only when it lies within ±(2^53-1).
- **Default type**: a plain number has type I32 in every I32 position: an annotation, an argument, a function result, a constructor field, a write to a place declared I32 or holding an I32, and the operand of `is`. The conversion checks the range and fails with IntegerOutOfRange outside it. No other sized type takes a plain number. A binding that holds a plain number also takes an I32 value, and from then on has type I32 in both the check and at run time, so comparing it with a plain number is a TypeMismatch. A branch, loop, or function body that may assign such a binding leaves its type unknown to the check, so the check defers to run time there. Arithmetic promotion is a separate rule.
- **Void**: the return type `Void` of a function declared `fn name() : Void => ...`. Its only value is the Void value, which is not a number. It is a return type only: a binding, parameter, field, or array element cannot be Void.
- **Struct**: a named record type declared at the start of a program, such as `struct Point { x : I32, y : I32 }`. Its name starts with a capital letter. A struct value is a record tagged with its struct name, and the tag survives every copy, field write, and move.
- **Function**: a named expression declared after the structs, such as `fn add(first : I32, second : I32) : I32 => first + second;`. Its parameters are sized integers, Bool, or function types, and its return type is a sized integer, Bool, Void, or a record when omitted, inferred from its body. A declared function sees its parameters, the structs, and the functions declared before it, never a caller's bindings. A function declared among statements also sees the bindings in scope where it appears, and can read and write the `mut` ones; it binds its name there, so it cannot call itself or a later function. It is not a value by name: it cannot be copied, assigned, or passed by name. A `this` record may hold it, and then its captured bindings live as long as that record.
- **Function value**: a declared function held as a value, made by `&name` and typed by a function type such as `&(I32, I32) => I32`. It captures the functions declared before its declaration and no bindings, so it is pure and cannot reach or change caller state.
- **Token**: a kind and its text. Kinds are punctuation, keyword, number, name, string, and unclosed string. A quoted literal is one string token; an unclosed quote is its own kind. Source spans come with the near-term item below.

### Bindings and scope

- **Binding**: a name paired with a value, introduced by `let`. `let mut` allows reassignment. A binding keeps its annotation for its whole life, so reassignment checks the annotation itself, not only the type of the value it replaces. An annotated array keeps its length.
- **Annotation**: an optional type after the name: a sized integer type, `Bool`, an array type `[Type; length]` such as `[Bool; 3]`, where the type is a sized integer or `Bool`, a function type `&(Type, ...) => Type` whose parameter and result types are scalar, or a declared struct name such as `Point`. Examples: `let x : U8 = 100U8;`, `let x : Bool = true;`, `let x : [Bool; 3] = [true, true, true];`, `let p : Point = Point { x : 1I32, y : 2I32 };`. The value must have exactly that type when the binding is made, except that a plain number takes the default type I32 in an I32 annotation. Reassignment must keep the type.
- **Scope**: the bindings visible at a point, innermost first. Inner names shadow outer ones.
- **This record**: the value of the expression `this`, a record of the scope keyed by name, with the innermost binding of each name winning. Each field is that binding's own cell, so a field read sees later changes, and a function declared among statements is a field too. `this.x = value;` writes the binding `x` instead.
- **Reference**: a borrow of a binding, read-only (`&x`) or writable (`&mut x`). It is a live alias of that binding. A reference may be stored only in a binding or array slot that lives no longer than its target, so it never outlives its target.
- **Block**: bindings followed by one result expression. A function body may end after its statements instead, and then gives 0, or the Void value when its return type is Void.

### Errors and purity

- **Result**: a tagged union, `ok` or `err`, used instead of throwing.
- **TuffError**: a structured enum stating what failed, where, why, and how to fix it. Its where names the module when the error comes from `interpretTuffModules`; an error with no token cause has index -1 and names the module instead.
- **Pure core**: no I/O, no dynamic code evaluation, no reads of ambient state.
- **Return**: the statement `return value;`, which ends the function body that holds it and gives its value as the call's value. Outside a function body it is an error.
- **Static check**: the pass that reports every error decidable without running the program, in all code, including code that never runs. It is pure and ends before evaluation starts. It also records each function's result type, which the evaluator reads for `is F`.

## Structure

Dependency direction is strictly downward. No cycles exist; `madge --circular` in `lint` enforces this. Each stage is a folder under `src/`, and no folder holds more than 10 files.

### Layers

1. Entry points: REPL and file runner. The only layer allowed to do I/O.
2. Public API: `src/index.ts`, which exports `interpretTuff`, `interpretTuffModules`, and their types. It composes the stages and `modules.ts`, and nothing else.
3. Stages: `lex/`, then `parse/`, then `declarations/` and `check/`, then `eval/`. Each stage depends only on the core and on the stages beneath it. `check/` and `eval/` each need only the core, so neither sits above the other, and `check/` sits beside `declarations/`.
4. Core: `errors.ts` (Result, TuffError, ErrorWhere, describeError), `error-builders.ts` (one constructor per error kind), `ast.ts` (AST types and the operator set), and `types.ts` (the static types, shared by the checker and the evaluator). The core depends on nothing above it.

### Pipeline

1. `lex/tokenizer.ts`: a character scanner that emits typed tokens, each with its kind and text.
2. `parse/`: `expressions/` parses expressions by precedence (`parser.ts`), primaries and literals (`primary.ts`, `literals.ts`), and the `( expr )` condition (`conditions.ts`). `statements.ts` dispatches statements, `blocks.ts` parses statement lists and branches, `block-ends.ts` finds where a body ends, `assignments.ts` parses assignment statements, `annotations.ts` parses types, and `parse-errors.ts` holds the parser helpers.
3. `declarations/`: `structs.ts`, then `functions.ts`. They parse the declarations at the start of a program in order, and each takes the expression rule as a parameter.
4. `check/`: `program.ts` checks each function body, with only the functions declared before it visible, records each function's result type (declared, or inferred from the body), and then checks the program body. `expressions.ts` gives the static type of an expression, `statements.ts` checks statements and branches, and `env.ts` holds the static bindings, the return target, and the result types of earlier functions. A failed check stops the pipeline before evaluation.
5. `eval/`: evaluates the AST in layers, bottom first. `values.ts` (the value model, and the type tests against core's static types) and `operators/` (operator tables, `compare.ts` for comparison rules, and `promote.ts` for the plain-number default and promotion helpers) come first. Then `bindings.ts` (lookup, annotation checks, the rule type), then `assignments.ts`, `statements.ts` (one rule per statement kind, yielding a flow), `calls.ts`, `references.ts`, and `containers.ts`. `evaluator.ts`, the expression dispatch table and `evaluate`, comes last. Each module depends only on modules before it in this order. Cells change in place for assignment and moves until Future Work item 2 lands.

### Shared rules

- `ast.ts` holds AST types, so the evaluator depends on the AST rather than on the parser.
- The program path and the module path share the declaration front end, `parseDeclarations` in `parse/source.ts`, which parses the struct and function declarations. Each caller then parses its own statements. `checkDeclarations` in `check/program.ts` does the same for the declaration check, so `checkProgram` and `checkModule` cannot disagree about it.
- Each error kind has one constructor in `error-builders.ts`, which every stage calls.
- Static types live in core's `types.ts`, so the checker and the evaluator's type tests read one set of rules.

### Dependency rules

- A stage imports the core, the stages beneath it, and earlier modules of its own stage in the order above.
- `modules.ts` compiles one module to its exported record. It imports the stages and the core, never `index.ts`, and `index.ts` imports it, so no cycle forms. Its `rootScope` builds the outermost scope that both paths use.
- `check/` and `eval/` import the core and their own modules, and never each other. The expression rules receive the statement-list rule as a `CheckRules` parameter.
- A rule that would close a cycle receives the other rule as a parameter. No parser module imports the expression parser.
- The shape of a statement-level `if` is recognized by one function that statement-block detection, statement lists, and the body parser all share, so they cannot disagree about it.
- The default type of a plain number, I32, is declared once in `ast.ts`. `check/` and `eval/` both read it from there, so the static and runtime rules cannot disagree about it.
- The binary operator set is declared once in `ast.ts`. The tokenizer, the parser, and the statement-or-expression rule all read that set, so no operator can be known to one and missing from another.

### Size limits

- No directory holds more than 10 files; `scripts/check-file-count.ts` enforces this in `lint`.
- A file over 500 lines, a function over 100 lines, or a function with complexity above 15 is a split signal; ESLint warns on each.
- A `.ts` file over 2000 code lines is a hard failure. Code lines exclude comments and blank lines; `scripts/check-file-length.ts` enforces this in `lint`.
- The duplication check (`cpd`) scans every file under `src/`, so no new file escapes it.

### Tests

- Tests live beside their code (`*.test.ts`). Each stage's test file covers that stage's rules, and `index.test.ts` covers only the public API.
- Tests import the public API and `test-support.ts`, never a stage's internals beyond their own folder.

## Recursion

Recursion is limited to the parser, the statement rules, the static checker, the evaluator over the AST, and the type tests over nested types. Mutual recursion is forbidden, within a file and across files.

### Passing rules as parameters

- A rule that would close a cycle receives the other rule as a parameter, as `blockBody` receives `parseExpr`.
- Each expression kind is evaluated by its own rule, and each rule receives `evaluate` as a parameter. The evaluator never runs during parsing.

### Acyclic calls

- A declared function's body sees only earlier declared functions. A function declared among statements sees only earlier functions and the bindings where it appears, and it is never copied into a binding by name, so the call graph has no cycles and no call recurses by name. A record built by `this` may hold it, and calls are bounded by the call-depth limit: a call nested deeper is a CallTooDeep error.

## Grammar

### Logical and comparison operators

- `||` binds loosest, then `&&`. Both short-circuit and take booleans. The static check covers the right side even when it does not run, so `false && 1` is a TypeMismatch.
- Comparisons `<`, `<=`, `>`, `>=`, `==`, and `!=` bind tighter than `&&`, do not chain, and yield booleans. Ordering takes two numbers or two sized integers of one type; equality takes two values of one type. Comparisons never promote a plain number to a sized type, so `1 == 1U8` is a TypeMismatch.
- A type test `value is Type` sits at the comparison level, does not chain, and yields a Bool: true when the value has exactly the annotated type, so `2U8 is U8` is true and `2 is U8` is false. A plain number tests as I32 only when it lies in I32's range, so `1 is I32` is true and `3000000000 is I32` is false, not an error. The type takes the same forms as a let annotation, or is the name of a function declared before the test, which tests the value against that function's result type. An undeclared name is an InvalidTerm error, a Void operand is a TypeMismatch, and a function whose result type is unknown or is itself a function type is a TypeMismatch. The test reads its operand without moving it, so `a is [I32; 2]` leaves `a` usable.

### Arithmetic and unary operators

- Bitwise `|` and `&` sit between `&&` and comparisons, and `<<` and `>>` between comparisons and `+ -`. Bitwise operands are 32-bit signed integers and a shift amount is from 0 to 31; otherwise the result is a BitwiseOutOfRange error. The `&` after an operand is bitwise-and, and at the start of an operand it is a reference.
- `+`, `-`, `*`, and `/` fold left to right, with `*` and `/` binding tighter. Division truncates toward zero, and a zero divisor is a DivisionByZero error.
- A sized integer takes `+`, `-`, `*`, `/`, `|`, `&`, `<<`, and `>>` at its own type. Its operands are not limited to 32 bits, but a shift amount is still from 0 to 31, and a negative shift amount is equally invalid. Results must stay within the type's range, or the result is IntegerOutOfRange, which names the type. Unary `-` needs a signed type; a `-` directly before a signed literal folds into it, so `-128I8` is valid. A plain number in one of these chains takes the sized type of the sized operand it meets, so `1 + 1U8` is a U8 with value 2. The promoted number must lie within that type's range, or the result is IntegerOutOfRange, so `300 + 1U8` and `-1 + 1U8` are errors. A plain number may be a shift amount beside a sized operand, as in `1 << 2U8`. Two different sized types never mix, which is a TypeMismatch, and this applies after promotion, so `1 + 1U8 + 1U16` is a TypeMismatch at the second `+`.
- `!` takes a following factor and a boolean, so `!!x` nests. A single unary `-` precedes a primary: a number, a name, a group, a block, or an if.

### Blocks and if

- `if (cond) a else b` takes a boolean condition and requires both branches; the else branch is a comparison, so arithmetic and shifts after it belong to the else branch, while `|`, `&`, `&&`, and `||` after it apply to the whole if.
- A `{` at statement position opens a statement block when its contents begin with a statement or an if statement, and the token after its `}` ends the statement.
- `while (cond) { body }` is a statement. It runs the body while the boolean condition holds, with no step limit yet. The body is a block or one unbraced statement other than `let`. The body's bindings end with each pass, and its changes to outer mut names persist.
- An `if` statement's then and else branches are each a block or one unbraced statement other than `let`, which may itself be an `if` or a `while`. The two branches may mix forms, as in `if (c) { x += 1; } else x += 2;`. An `if` that begins like an expression, such as `if (c) 1 else 2`, stays an expression.
- `x op= value;` on a mut name is the same as `x = x op value;`, for `+=`, `-=`, `*=`, and `/=`.

### Blocks as values

- A block used as a value ends in a final expression.
- A function body may end without one, after its statements and at its closing brace, and then gives 0, or the Void value when its return type is Void.
- A program made only of statements evaluates to 0.

### Names and numbers

- Names bind with `let`. Undeclared names and assignments to immutable names are errors. A `let` may annotate a sized integer type or `Bool`, as in `let x : U8 = 100U8;` or `let x : Bool = true;`; the value must have exactly that type, except that a plain number converts to I32 in an I32 annotation. So `let x : I32 = 1;` is valid and `let x : U8 = 1;` is a TypeMismatch.
- Numbers are JavaScript doubles. Results above 2^53 are rejected, so precision is never lost silently.
- A sized literal such as `100U64` or `-128I8` is exact and must lie within its type's range, or the literal is IntegerOutOfRange. The suffix is case-sensitive, so `1u64` is an invalid term.

### Arrays

- An array literal `[a, b]` takes its element type from its elements, so `[[1], ['a']]` is an error. An empty literal `[]` is an error because it has no element type.
- `name = expr` and `name[i] = expr;` must keep the type of the target, at every depth.
- `array[i]` reads an element. Negative or out-of-range indexes are IndexOutOfRange errors.
- Indexing a name does not move it. Reading a whole array by name moves it, so a later use is a UseAfterMove error until the name is assigned again.
- A nested array read is a copy, so the copy can be changed without touching its source.
- Arrays cannot be compared or returned as a program result.
- `&x` borrows a declared name read-only and `&mut x` borrows it writably (only if `x` is mut). `*r` reads through a reference and `*r = v;` writes through a mutable one. Reading through a reference copies the value, so it never moves the target. A reference cannot be stored where its target would outlive it (ReferenceEscapes), and cannot be a program result or compared.

### Records

- A record literal `{ name : value, name : value }` has named fields, each holding any value. A field name is used once. A `{` followed by a name and `:` is a record, never a block.
- `pt.x` reads a field, and chains such as `pt.a.b` read nested fields. Reading a field copies any array in it. An unknown field is an UndefinedField error.
- `pt.x = value;` assigns a field when both the binding is mut and the struct declares that field mut, and the value must have the field's type. An anonymous record's fields cannot be assigned. A field write changes the field's cell in place, so every record holding that cell sees it, and a struct value keeps its struct name.
- A record moves on whole-name use, as an array does, so a later use is a UseAfterMove error. Reading a field does not move it, but a field whose cell belongs to a moved binding is a UseAfterMove error, since a record built by `this` shares that binding's cell.
- A struct declaration `struct Point { x : I32, y : I32 }` starts the program and names a record type. Its name starts with a capital letter, and each field has a scalar or array type; a field marked `mut x : I32` may be assigned. A constructor `Point { x : 3I32, y : 4I32 }` builds one value with every field once and each field's type, and a plain number converts to I32 in an I32 field, with a range check, but to no other sized type.
- A let annotation `: Point` accepts only a value built by Point's constructor, so an anonymous record does not match. An undeclared struct name in an annotation is an InvalidTerm error, and an undeclared constructor is an UndefinedStruct error.
- Records cannot be compared or returned as a program result. Comparing them reports a TypeMismatch that names the record.

### Functions

- A program declares its functions after its structs and before its body, and a function may also appear among the statements of a block, where it binds its name. Each declaration is `fn name(p : Type, ...) : Type => expr;`. A braced body `{ ... }` ends the declaration at its closing brace, with no `;`. A parameter type is a sized integer, Bool, or a function type; a return type is a sized integer, Bool, or Void, and may be omitted. A Void function's result must be the Void value, and a non-Void result is a TypeMismatch.

### Return

- `return value;` is a statement. It may stand in any statement position of a function body, including an unbraced `if` or `while` branch, and it ends the call with its value, so the rest of the body does not run.
- A return outside a function body, including inside an expression block or at the top level, is a ReturnOutsideFunction error.
- A returned value may not hold a reference to a binding of its function (ReferenceEscapes). A plain number returned from a function whose return type is I32 converts to I32, with a range check.
### Function types and calls

- A function type `&(Type, ...) => Type` takes scalar parameter types and a scalar result type. It nests: a parameter may itself be a function type, so `&(&(I32) => I32) => I32` is valid. Nested parsing receives the annotation rule as a parameter, so the parser has no mutual recursion.
- `&name` of a declared function that no binding shadows yields a function value. `&mut name` of a function is a TypeMismatch.
- A call `name(args)` first looks up a binding named `name` and calls the function value it holds, innermost binding first. Otherwise it calls the declared function of that name.
- A call `name.field(args)` calls the function held in a record field. As a statement it ends with `;`, as `name(args);` does.
- A declared function's body runs in a fresh scope holding only the structs and the functions declared before it. A function value's body runs with the list of functions captured by its `&name`. A function declared among statements runs in a scope over the one it appears in.
- A call followed by `;`, such as `add();`, is a statement whose value is discarded.
- A function value matches a function type when its parameter and result types are equal. A `mut` binding of a function type may be reassigned to any function value of that signature. A function with an omitted return type matches a function type by its inferred signature.
- Arguments must match each parameter's type exactly, except that a plain number converts to I32 for an I32 parameter, and the argument count must match. The result must match the return type when one is declared, with the same I32 conversion for an I32 return type. An omitted return type accepts only its inferred type. A Void return type accepts only the Void value, and a function type cannot have a Void result. A mismatch is a TypeMismatch, and an unknown name is an UndefinedName.
- Parameters are immutable bindings with their annotations. A body cannot call itself or a later function.

### The this record

- `this` is a reserved word that reads as a record of every binding visible at its point. `this.x` reads the binding `x`, and `this` alone is a record, which cannot be compared or returned as a program result.
- Reading `this` copies no array and moves nothing. A visible binding that was moved is a UseAfterMove error, so `this` never changes any name's moved state.
- `this.x = value;` assigns the binding `x` exactly as `x = value;` does, so `x` must be mut and the value must match its type. `this.x op= value;` does the same for `+=`, `-=`, `*=`, and `/=`. It is not a field write, and the record itself is never changed.

### Tokens

- Brackets, operators, `=`, `:`, `.`, and `;` are self-delimiting, so spacing never changes meaning.
- Spaces, tabs, and newlines separate tokens. `true` and `false` are booleans. Reserved words such as `this` and `is` are keyword tokens and cannot name a binding. A single-quoted literal such as `'a'` is a one-character string, with backslash escapes for backslash, single quote, newline, and tab; `==` and `!=` compare strings, and other operators reject them.
- The parser dispatches on token kind, never on token text. An unclosed quote reports as an unclosed string, never as a bad escape.

### Static checking

- Every block is checked, including untaken `if` branches, `while` bodies, function bodies that are never called, and the right side of `&&` and `||`.
- A plain number in an arithmetic or bitwise chain takes the sized type statically, so `300 + 1U8` has type U8 and passes the check. Its range is a value error, reported as IntegerOutOfRange at runtime.
- A plain number is compatible with an I32 position, so `let x : I32 = 3000000000;` passes the check and fails at runtime. Where the check cannot know a place's type, the I32 conversion happens at runtime only.
- The check reports type, name, mutability, annotation, arity, signature, Void, and return errors. It never reports value errors, moves, or ReferenceEscapes; those stay runtime-only.
- An omitted return type is inferred from the body. It is unknown only when the body depends on running the program, and unknown matches any type.

### Compatibility

- Number literals follow JavaScript number syntax. Widening the grammar is additive; narrowing it is breaking.

## Potential Problems

### Resource limits

- Very large sources and deeply nested expressions can exhaust time or the call stack.
- Nesting counts every nested construct against one limit of 1000 levels. Exceeding it is `NestingTooDeep`.

### References

- A read-only borrow observes later writes to its target, and no borrow excludes another, so aliasing is unrestricted.
- Storage checks compare the target with the holder's scope, not the scope of the store, so a block cannot leave a reference behind in an outer binding.

### Stack safety

- Operator chains fold with `reduce`, so their length never depends on the call stack.
- Exception-based failure paths creep in unless the Result pattern is enforced from the start.
- Call depth is bounded by MAX_CALL_DEPTH (200), so calls cannot exhaust the stack; a deeper call is a CallTooDeep error.

### Static check

- The check is conservative: it reports only errors decidable without running the program, and anything it cannot decide is unknown and fails nothing.
- Value errors and moves cannot be proven statically, so a program can pass the check and still fail at runtime.
- The check and the evaluator both encode the compatibility rules. Static types and the plain-number default are shared through core, but the runtime type tests are a second encoding until Future Work item 10 lands, so a rule changed in one must change in the other.
- Static errors are reported before any runtime error. The check runs before evaluation, so a non-terminating program still gets its static errors, and the error order follows the checker's order, not the source's.
- The evaluator reads each function's result type from the checker's map, so it runs only on a program the checker has accepted.

### Return types

- An omitted return type is inferred statically, so a wrong type surfaces where the function is declared, unless the body depends on running the program.
- Function-type matches compare the inferred signature, and `signatureOf` and `is F` must read the same inferred result type, or a function value and a type test could disagree.

### Layering

- The layer order in Structure is enforced only by cycle detection. An import that points upward without closing a cycle passes lint, so it needs review.

### Modules

- Every module is compiled and run when `interpretTuffModules` is called, even one the entry never reads, so an unused module that fails fails the whole program.
- A module runs before the entry is checked, so a module's runtime error can come before an entry static error. All static errors, of every source, should come before any runtime error.

### Growth

- Dispatch functions grow with every new expression kind. Each kind should get its own rule instead.
- Each object-shaped value carries a `kind` tag that its type requires, so a new variant without a tag fails to compile instead of being misread by a property check.

## Security Concerns

Source is untrusted input. It arrives from the REPL, from files, and from a model that writes Tuff code.

### Code execution and host access

- No `eval`, `Function`, or dynamic import of anything derived from source.
- No filesystem, network, process, or global access. Host capabilities are passed in explicitly and absent by default.
- A return cannot hand a reference out of its function, so a call never aliases the caller's bindings through its result.
- A declared function's body is a pure expression over its parameters and earlier functions. A function declared among statements also reads and writes the bindings where it appears and stays inside that block, but it performs no host access.
- A function value captures declared functions only, never a caller's bindings, so passing one cannot leak mutable state.
- `this` shares the bindings visible at its point and reads no host state. `this.x = value;` changes only the binding `x`, under the same mut, type, and move rules as `x = value;`, and no host state.

### Input tokens

- Operators are recognized only by the tokenizer's character scanner, so no source character can form a token outside the grammar.

### Output and limits

- Output is data only. Values are never rendered as markup or executed by the caller.
- Limits on source size, nesting depth, and evaluation steps keep hostile input from hanging or crashing the host.

### Known gaps

- Nesting depth is enforced. Source size and evaluation-step limits are not enforced yet.
- Model-driven prompt injection reaches the evaluator through source text. The host-capability whitelist must be designed before any host function exists.
- A function declared among statements cannot be tested with `is`, which is an InvalidTerm error, and `&name` of it is a TypeMismatch error.
- A function declared among statements may reuse the name of a declared function, and then shadows it from its declaration on.
- A function declared among statements can leave its block inside a record built by `this`, so its captured bindings live as long as that record. A call nested deeper than MAX_CALL_DEPTH is a CallTooDeep error, so no call overflows the JavaScript stack.
- The static check reports ReferenceEscapes only for a reference stored by `let` or by a whole-name assignment. A store through `*name =`, `name[i] =`, or `name.field =` is checked only when it runs.
- Module sources are untrusted input too. Every one is parsed, checked, and run, including modules the entry never names.

### State changes

- The interpreter changes no state outside its own evaluation. Any future host function is an unauthenticated state change and needs an explicit capability grant.

## Future Work

### Near term

1. Add character spans to typed tokens, replacing the token-index `where` of each `TuffError`.
2. Track moves as state threaded through the fold instead of flags on cells, so the evaluator stays a pure fold.
3. Move the expression tests out of `index.test.ts` into the stage test files, so `index.test.ts` covers only the public API.
4. Retire `U64OutOfRange`: one `IntegerOutOfRange` kind carries the type name and bounds for every sized type, U64 included.
5. Make every parser rule dispatch on token kind. Rules compare token text through `textAt` today, including the `is` check in `parseComparison`.
6. Derive the annotation names, the `let` type check, and the `let` error hint from one declaration in `ast.ts`, instead of writing `Bool`, the type list, and `annotationName` by hand in several places.
7. Allow struct-typed fields, so a struct can name another struct as a field type.
8. Report a wrong argument count as an ArityMismatch and an unknown function as an UndefinedFunction, instead of reusing TypeMismatch and UndefinedName.
9. Decide whether a record built by `this` should copy its arrays, since its fields now share the bindings' cells.
10. Report a name a module does not mark out as NotExported, instead of UndefinedField.

### Later

1. Add a REPL that prints `TuffError` values in full.
2. Move every size limit into one config, so the 500-line warning and the 2000-code-line error cannot drift apart.
3. Add resource limits (source size, depth, steps) as interpreter options with safe defaults.
4. Accept compound assignment on array elements and through references, as `a[0] += 1;` and `*r += 1;`.
5. Allow nested function types in parameters, and function types as return types and struct fields, parsing nested types with the annotation rule passed as a parameter.
6. Let a module import another module by name, with cycle detection over the import graph, since madge cannot see imports inside a program.

## Performance

### Parsing and evaluation

- Tokenizing and parsing should be linear in source length. Avoid regular expressions with nested quantifiers.
- The static check copies the element list for each array element and the field map for each record field, so a literal of n elements costs n squared.
- A field write changes one cell, so its cost does not depend on the record's size.
- Statement-block detection scans forward to the matching `}`, so nested blocks can cost source length times depth.
- Plain-number conversion copies the array or field map once per element or field, so converting a literal of n elements costs n squared.
- Recording result types copies the function map once per function, so checking n functions costs n squared.

### Scope and loops

- Scope lookup walks bindings in order, so many `let` statements can make evaluation quadratic. A map by name avoids this.
- Each call builds a new root scope and each `&name` copies the list of earlier functions, so both cost time in the number of declared functions.
- `this` builds one field per visible binding on each read, so its cost grows with the number of bindings in scope.
- Step limits will guard unbounded loops, which the language will eventually need.

### Arrays

- A nested read copies one level, so reading a row costs the row's length. Large grids may need a persistent structure.

### Measurement

- Real measurements should come from a profiler once the pipeline exists. No optimization is planned before then.
