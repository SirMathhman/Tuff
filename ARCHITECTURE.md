# Tuff Architecture

## Definitions

- **Tuff program**: a statement sequence ending in an expression; a single-block program takes its statements: `let`/`let mut` bindings, `fn`, `struct`, `type`, `namespace`, and `object` declarations, blocks (value discarded), expression statements, and while loops; `;` is optional before `}`, end of program, or after any statement ending in `}`.
- **Assignment**: an expression whose value is the assigned value; permitted to `let mut` bindings, to an uninitialized declaration's first assignment — its initialization (Uninitialized declarations) — mutable-reference dereferences, array elements of a `let mut` array or of a mutable reference's pointee, and `mut` fields.
- **Block and if expressions**: `{ ... }` takes its final expression's value; `if (c) a else b` selects a branch, else required (no unit value).
- **Literals and operators**: `'c'` evaluates to its Unicode code point; array literals are homogeneous. Kind rules: arithmetic/ordering on numbers, logical on booleans, equality and if branches on matching kinds, conditions on boolean; untypeable operands suit every kind.
- **References**: `&E` borrows (a snapshot), `&mut E` aliases a mutable variable, `*E` dereferences. Block-local references cannot outlive their blocks; references are never valid program values.
- **Exit code**: the finite integer a program evaluates to; anything else is a type error, except booleans (true → 1, false → 0). A valueless program exits with `process.exit`'s code.
- **Result**: the `Ok<T> | Err<X>` monad every fallible function returns; throw statements are banned; exceptions must never cross a module boundary.
- **TuffError**: a structured error carrying `kind`, `message` (what), `context` (cause), `purpose` (why), `fix` (how); missing any field is a defect.
- **Compile vs runtime**: compile decides everything before execution; runtime is what remains.
- Invariants: the file-level import graph is a DAG (within-file recursion is fine); nothing under `src/compiler/` or `src/runtime/` imports `src/index.ts` — the entry orchestrates downward, and `src/cli.ts` is its one caller.

### Structs

- A declaration `struct Name { [mut] field : Type, ... }` contributes no value. Struct names live in a program-wide, hoisted type namespace — unlike `fn` names, they are not scope-local. A struct declared inside a namespace carries a qualified name and resolves by it alone — see Namespaces. A name declared twice, or a field name repeated within one declaration, is a defect. A type parameter list may stand between the name and the field list — see Struct type parameters.
- A literal `Name { field : value, ... }` initializes every declared field exactly once: no unknown field, no field twice, no field missing; each value satisfies its field's declared type.
- A field declared `mut` is assignable through a struct value held by a `let mut` binding, and the assigned value must satisfy the field's declared type; a field declared without `mut` is read-only. A member access naming a field the value's struct does not declare is a compile error. A reference pointee type or an array element type cannot name a struct or alias yet; see Future Work.
- A struct annotation accepts any expression whose value is that struct — a literal, a variable, a call, a dereference, or a branch — resolving struct-ness through the expression, not through three fixed syntactic forms.
- `is Name` is exact: every struct value carries a hidden name brand (Tuff identifiers cannot contain `$`, so a brand cannot collide), and only a value branded as that struct passes; a reference box or any other object is not one.

### Type aliases

- A declaration `type Name = Type` contributes no value: the name stands for its target wherever a type is written, and an optional type-parameter list — `type Option<T> = Some<T>` — stands between the name and the equals. Alias names share the structs' program-wide, hoisted type namespace; a name declared twice is a defect.
- A resolution pass substitutes every alias use — a let annotation, an fn signature, a struct field, an `is` operand, or another alias's target — with its target, following chains, before checking begins. The checker and emitter never see an alias name; this pass is the one allowed to mutate the parsed AST.
- A generic alias's use supplies one type argument per declared parameter — a bare use, which would leave the parameter unresolved and naming no struct, or a count mismatch is a defect — and the pass substitutes each argument for its name in the target, recursively through instantiated type arguments and a union target's members, producing fresh nodes: one declaration serves every instantiation.
- A chain that cycles, mutual or self, is a defect, and an alias's target is validated even when the alias is unused. An alias expanding to a function type inside a function type is a defect: function types do not nest.
- An alias name is not a struct constructor: a literal `Name { ... }` whose name is only an alias is an unknown-struct error.
- An alias declared inside a namespace carries a qualified name and resolves by it alone — see Namespaces.

### Union types

- A union `A | B` is two or more type forms separated by `|`; a value satisfies it by satisfying any one member. `||` is the logical-or token, a distinct punct the lexer matches first, so a union's `|` never collides with it.
- The members are base types: a union does not nest, and a function type is no member the grammar admits. A union stands wherever a type is written — an alias target, a let annotation, a fn parameter or return annotation, a struct field annotation. A type argument, an array element, and a reference pointee admit base types alone, so a union there is a parse error.
- An is-check's target rejects a union at parse time: is decides by a single type form, so `x is A | B` is a parse defect that names the advice, not a verdict the checker or emitter would have to guess.
- The resolution pass resolves a union's members through the aliases they name, and a generic alias may target a union — a use substitutes its type arguments into each member. The validate pass validates each member, so a member naming an unknown struct is a defect the union does not hide.
- The check decides a union by trying each member and taking the first the value satisfies; a signature match decides by any member on either side; and emission joins the members' TypeScript forms with " | ".

### Literal types

- A literal in type position is a literal type — the type whose only value is that exact literal. Every family stands: string, number — suffix-validated like expression position — boolean, `true` and `false`, identifier tokens the type position reads as expression position reads them, and character, whose pin's value is its code point. A pin is the bare token: a sign is no part of the grammar.
- It stands wherever the base grammar stands — a let or parameter annotation, a fn return, a struct field, an alias target, a function type's parameters and return, and an `is` operand — and nowhere the grammar admits names alone: a reference pointee (References), a type argument (Instantiation), an array element. The exclusion stands confirmed: a literal pointee would imply some temporary allocation of the value on the stack, which makes no sense.
- The literal-itself rule: the initializer, argument, or assigned value must be a same-family literal with the pinned value — a variable, a call, or an expression fails even when it holds the value at runtime, mirroring the integer name's rejection of an untagged initializer.
- The families stay apart under strict equality: a string pin admits strings alone, a boolean pin the boolean; the numeric family — a number pin or a character pin — admits number and character literals alike by value.
- A literal type's `is` operand is the value equality — `x is "foo"` is `x === "foo"` at runtime — a failed equality a value, not a defect (is checks).
- The dispatch precedes the type-name lookup, so a quoted `"Str"` is the string's literal type, never the `Str` name.

### Literal kinds

- Everywhere else the pinned value is its family's kind: `Str` accepts a string pin, a string-literal-typed parameter records string-ness like a `Str` parameter's, the kind machinery sees the family through call returns and field stamps, and a suffixed pin tags a binding like the integer name it mirrors — `3U8` pins U8, and a plain number, a character, a string, and a boolean pin nothing.
- Emission carries the TypeScript literal — fn signatures and struct interfaces — the character pin's code point, and the value equality at the equality tier (Emitted types).

### Namespaces

- `namespace Name { declarations }` declares a namespace in the program's top-level statement list; a namespace body holds struct, type alias, fn, object, and nested namespace declarations — no `let`, no expression statement — and a nested namespace extends the path (`Foo::Bar`). The declaration contributes no value and registers nothing at runtime. The block form is a block position, so a namespace stands at the top level, not inside a single-block program's braces.
- `namespace` is contextual like `out` and `global`: consumed only in the declaration's shape — a name followed by `{` — and a plain identifier everywhere else, so a binding, parameter, or fn named `namespace` works unchanged. A namespace path is declared once per program, like a struct name; a second declaration of the same path is a defect.
- Every declaration a namespace holds carries a **qualified name** — the namespace's path joined to its own with `::` (`Foo::Point`, `Foo::Id`, `Foo::bar`) — and the path's own segments as a field, so qualifiedness reads from the declaration, not the name's shape; the bare name resolves to nothing: qualified-only access, like Rust module paths. One leaf module owns the convention — the join, the qualifier, and the emitted-name mapping (Modules).
- A qualified name stands in every type position — a let annotation, a fn parameter or return annotation, a struct field, an alias target, an `is` operand, a type argument — and in expression position: a struct literal (`Foo::P { ... }`, generic `Foo::Box<I32> { ... }`), a fn call (`Foo::bar()`), and a fn value (`let f = Foo::bar`).
- A namespaced fn hoists into the scope the namespace stands in, under its qualified name, and joins no `this` machinery: no view member list carries a qualified name, and the member-exposure `is` form names bare declarations. A namespaced fn's body reads the program's view. The `X.this` form admits a qualified name for an object alone — the record, wherever the name resolves (Objects) — and `Foo::bar.this`, a namespaced fn's, is a compile error.
- Emission maps a qualified name's `::` to `$` for emitted interface names, fn names, and call sites — Tuff identifiers carry no `$`, so no collision — while the struct brand string keeps the qualified name (`$struct : "Foo::Point"`). Emission carries no privacy logic.

### Namespace visibility

- `out` — the contextual keyword — marks a struct, type alias, fn, or object declaration inside a namespace body **exported**: reachable as its qualified name from anywhere. `out` before `namespace` or `let` is no export form, and a declaration no namespace encloses — a top-level one — is never private. A declaration written without `out` is **private** to its namespace's body.
- Privacy is lexical: only a reference that stands inside the namespace that declares it resolves a private name — including from a nested namespace, and from the declaration's own fn body, so recursion works. A reference from outside — the top level or a sibling namespace — is a compile error. The rule is per-reference, not per-signature: an exported declaration may name a private type in its own annotations, and a value of that type escapes through it (Potential Problems).
- Enforcement is the validate pass alone: the walk maintains the enclosing-namespace stack, the collect pass gathers the private qualified names, and every qualified reference — a type, a literal's name, a fn path, a type argument, an `X.this` form — is gated against the stack. The checker and emitter carry no privacy logic; the validate pass rejects an out-of-namespace reference before checking runs.
- The enclosing-namespace stack belongs to one walk: it is filled and drained per walk and never carries between programs — a stale entry would let a later program resolve a private name it may not.
- The gate is enumeration-based: the validate pass names every position a qualified name can stand in, and a new name-carrying position must join it — the walk's exhaustive tripwire catches a new expression kind, not a new field on an existing one (Potential Problems).

### Module sets

- `executeTuffModules` compiles a set of sources keyed by their `::`-joined paths and runs the entry module's: the entry's path names one of the keys, and its source parses as a program — its value is its final expression. Every other module's source parses as a module body — the fn-body statement list with `namespace` closed and no final-expression requirement — and its value is its record of out declarations (Out bindings).
- A module's record is the fn record's shape: one lazy getter per out declaration, in declaration order. A bare declaration stays private to the module, out of the record — the record's shape is the module's privacy at emission. A qualified module path stands in expression position as the record: `std::lib.x` reads the member, and a member outside the module's export list is a compile error naming it, while a read through a copy of the record stays unchecked, as through any name the checker cannot see.
- Modules compile independently: each checks against its own tables, and a qualified name in a type position resolves against the checking program's own declarations alone — types do not cross modules. A module body's `global.this` reads the module's own view, the scaffolding mirrored into its record construction. A module reading another's record works in any set order, while a module reading its own record is a genuine cycle with no value to return (Potential Problems).
- A defect in any module fails the call, its error's context naming the module; the entry parses, checks, and fails first, the program the call runs being the defect worth seeing first.

### Objects

- The declaration `object Name { declarations }` binds its name to a singleton record and contributes no value. `object` is a contextual keyword — consumed only in the declaration's shape, a name followed by `{`, and a plain identifier everywhere else — and every statement position admits it: top level, blocks, fn bodies, loop bodies, and namespace bodies.
- The name registers where the object stands — order-sensitive, not hoisted like a fn — so a forward reference is a compile error, and a second declaration of the name in one scope is a defect.
- The name is not callable: a dedicated compile error states the rule — there is always exactly one instance.
- Inside a namespace body the declaration joins the qualified names, and `out` exports it like every other declaration (Namespace visibility).
- Emission is the one-instance machinery: a record cell `let X$record = undefined;` and a getter function `X$get()` holding the body behind a cache check; every use of the name emits the getter call, the cell and getter names taking the emitted-name mapping (`::` to `$`) while member names stay raw.

### Object record

- The body holds the declarations a fn body's statement list holds: `out` declarations are record members — one lazy getter per member, in declaration order, under the raw name, the Out record's shape — and the rest are private, closure-read by members like an out fn member closure-reads a fn body's lets. Nested objects are legal.
- The record is lazy and cached: the body runs once, on the name's first use, and every later use reads the cached record; an unused object's body never runs. An object standing in a fn body is a singleton per execution of that scope — fresh per call.
- The record is reached by the bare name, by `X.this` — bare or qualified, inside a member or outside it — by the transparent prefix (`this.C` is exactly `C`), and by a member read (`C.x`). The qualified object name is the one qualified name `X.this` admits (Naming views).
- The record is no Tuff type — like an out record it is never a valid exit code — and an object name is no record promise and no member-exposure target.
- An object name joins no view: the program view lists the top-level lets and fns, and the nested stamp excludes object bindings.

### Strings

- A literal `"text"` evaluates to its characters; `\"`, `\\`, `\n`, `\t`, and `\r` escape inside it, and an unknown escape or a literal that never closes is a defect. A literal may span lines: a raw newline is one of its characters.
- Strings carry the string kind: arithmetic, ordering, and logical operators reject them, equality, if branches, and match arms and patterns require matching kinds, and conditions must be boolean.
- A string value has one member, `length`, yielding its length in UTF-16 code units — a character outside the basic multilingual plane counts twice, though a character literal is one code point; see Future Work. Any other member of a value the checker can see is a string is a compile error.
- String-ness is recorded on let bindings and on a parameter whose annotation makes the value a string — a bare `Str`, a length-pinned string, a string literal type, or a `*global` reference whose pointee is one (Global references) — and follows assignment — a string literal, a block expression whose value is one, or a name bound to one. The member rule consults that record; the operator kind rules do not, so a name bound to a string suits every operator and its misuse fails only at runtime.
- The checker cannot see string-ness through a call, a dereference, an index, a reference, a branch, or a member read, and those positions suit every kind; a string is never a valid exit code.

### Str

- The type name `Str` spells the string kind and plays for strings the role `I32` plays for integers: `[Str; 3]` is an array of three strings as `[I32; 3]` is an array of three integers.
- The postfix `Str[N]` belongs to `Str` alone and spells the length-pinned string type — a string of exactly N characters, the string counterpart of the bracket array — in bare position and as a pointee alike; every other type name keeps the single prefix spelling, and `I32[2]` is a parse error.
- The pin's length is checked wherever the checker can see a literal: a string literal carries the type of its own character count, so a literal of another length — in the annotation or at a pinned-string pointee — is a compile error, while a non-literal string passes unchecked, its length not being statically visible, mirroring the array annotation's rule for a variable. A value the checker cannot type passes too, following `Str`'s rule. The kind rules read the pin's stamp as the string kind, as they read `Str`'s. Emission maps the pin to `string`: the length is a Tuff-level guarantee.
- A `Str` annotation accepts a string the checker can see or cannot type, mirroring `Bool`, and `is Str` is a string shape check, so a `Str` binding passes it.
- A string literal is a pointer to its static data: `is *Str` asks whether the operand is a string itself, and a Tuff reference box fails the check; `is *mut Str` keeps the box semantics — a mutable reference wrapping a string. The pointer mechanics are future work.

### Void return

- `Void` is a return annotation that promises no value: the body is checked for its own defects, its value is neither checked nor typed, every call is untagged — operator operands suit it, Bool and Str bind it, integer/array/struct checks reject it — and the emitted body value flows through at runtime.
- The name is special-cased at the return annotation and nowhere else: elsewhere `Void` is no type — where identifiers are allowed it reads as one (a struct name the tables resolve, or the unknown-struct error), and the element position keeps its parse error. A struct named `Void` stays usable in every position but the return annotation; an out body rejects the annotation like any other.

### References

- A reference type's pointee is a type name, an array type, a length-pinned string, or another reference — `*I32`, `*mut [I32; 3]`, `*[I32]`, `*Str[3]`, `**I32`. An array pointee may omit its length; the unsized form belongs to pointees alone, and every other type site — a bare annotation, a parameter, a field, an `is` operand, an alias target — requires the length.
- Indexing through a reference auto-derefs its box: `ptr[0]` reads the pointee's element, the same read `(*ptr)[0]` makes. Reference-ness is recorded per binding — a borrow initializer or a reference-type annotation, on a `let` or a parameter — and follows a reference copied into another binding, so every visible reference auto-derefs. A `*global` annotation records none: its value is no box, and no auto-deref applies (Global references).
- A reference annotation's pointee chain is checked against what the initializer reveals: the pointee must be statically visible — a borrow of a variable, or a variable bound to a borrow — an array pointee's element kind must match the annotation's and its length too when the pointee is a literal and the type carries one, an unsized pointee constraining no length anywhere, and a nested reference pointee must be a reference of matching mutability. A pointee the checker cannot see is a defect.
- A shared reference is read-only: neither `*r = v` nor `r[i] = v` reaches through one; an element write through a mutable reference is checked against the pointee array's kind, as a write to a `let mut` array is.

### Global references

- `*global T` is the storage-qualified form beside `*mut T` and the shared `*T`: the value exists for the entire lifetime of the program — the `.data` section idea, Tuff's counterpart to Rust's `'static` lifetime. The qualifier sits directly after the `*`, and the two qualifiers never combine: `*mut global T` and `*global mut T` are parse errors.
- A global reference never boxes: the value binds directly, and the qualifier erases in checking and `is` checks — `*global T` decides exactly as `T` does — while emission maps the form to its pointee's. Fn-signature matching keeps it structural, as mutability is.
- A string literal is a global reference's natural value: it carries the pinned string type of its own character count, like a Rust `&'static str`, so `let str : *global Str[4] = "test"` binds the literal directly.

### Reference equality

- An equality whose operands are both references — a borrow or a reference-recorded binding — reads their pointees: `&x == &y` behaves like `x == y`, `!=` is symmetric, and a mixed comparison — one side not a reference — keeps the box reading.
- A borrow's pointee is the expression it borrows — the box it would build reads no more than its operand — and a reference-recorded binding's pointee is its box's value. A deref operand is no reference: `*r` reads the pointee already.
- The pointees compare as their own values do: records and arrays by identity, scalars and strings by value.

### Scope prefix

- `this.x` is exactly `x`: a member whose object is the name `this` desugars at parse time to the plain identifier, so every rule downstream — resolution, mutability, assignment, borrow, dereference, tags, the member rules — sees the identifier the prefix would have wrapped, and diagnostics name it too: `this.y` is the undefined-name error for `y`.
- Lookup is the scope stack's: innermost wins — `this.x` in a function reads the parameter, and a block-local binding shadows — and full lookup applies, so a runtime host binding reads through the prefix exactly as its bare name: `this.process` is `process`.
- Every form composes: `this.x = v` assigns to `x` under `x`'s mutability rules, and `this.f()`, `this.a[0]`, `&this.x`, `*this.r`, and `this.x is T` are exactly their bare forms.
- The prefix has meaning only before `.`: bare `this` reads the scope view — see Scope view — and `this[0]` and `this(...)` are the index and the call that value makes.
- `this` never reads a binding of its own name: a `let`, parameter, or `fn` named `this` passes the checker and fails at execution — see Potential Problems.

### Scope view

- Bare `this` evaluates to a live scope object — the view: one lazy getter per declaration, closing over bindings. A top-level function's view is the program's; a function nested beyond the top level carries its own `const $this`, shadowing the program's inside its body (Nested views). `$this` cannot collide: Tuff identifiers carry no `$`.
- Members are declarations and nothing else. The program view lists the top-level ones: reads are live — a rebinding shows through — fns read through even when declared later, and block-local bindings are not members, so the view reads the top-level binding. A namespaced declaration joins no view: it is read by its qualified name, and the member lists carry the bare names a read uses (Namespaces). An object name joins no view either — the record is reached by the name, the prefix, and `X.this` (Object record).
- Host bindings are not members: the prefix reads scope names (`this.process` is `process`), while the view lists declarations — a view member named after a host binding is undefined.
- A member read before its binding initializes is the engine's TDZ error mapped to `Err(runtime)` — liveness has no grace period.

### Using the view

- The view is a value the checker cannot type: it suits every kind like any other untypeable operand, passes the member-exposure `is` form only for its own names and fails every other `is` check, and as a program value is the object type error; `this[0]` and `this(...)` follow the value — undefined exits 0, the engine's not-a-function error.
- Read-only by construction: the view has no setters, and a member write is caught by member-assignment rules before emission. `this` is not a place: assigning it or taking a mutable reference to it is a compile error that names the scope view.

### Naming views

- `global.this` names the program view explicitly: the same value the top-level `this` reads — untypeable, not a place, is-rules as for `this` — reachable from any function despite the per-function shadow. `global.this.x` is a real member read, the view's getter firing live, not the desugar that makes `this.x` exactly `x`; a write through it is a member write on the read-only view.
- `global` is contextual like `out`: only the `global.this` form means the view — everywhere else an ordinary name, and a binding named `global` does not disable the form. `global.x` and bare `global` are undefined-name errors.
- `X.this` names the value a declaration carries. A fn X names X's view — what bare `this` reads inside X's body: the program's for a top-level X, its stamped chain for one nested beyond — or, inside an out fn member of X, X's record itself (Record promise). An object X names the object's record — bare or qualified, inside a member or outside it (Object record); a qualified name is the object's form alone, `Foo::bar.this` remaining a compile error, and a namespaced fn's body reads the program's view. Only a declared fn or object name is legal — a let, parameter, struct or host name, and an undeclared name are compile errors; a let named like the declaration passes only when its init carries it. The view object resolves where the reference stands, so a binding shadowed there shadows member reads — the is-form asks existence only.

### Nested views

- A function nested beyond the program's top level stamps its view at the declaration point: the union of every scope-stack name there — enclosing functions' bindings, block-local lets and fns — host names excluded. The checker writes the list; the emitter prepends the function's own `const $this`, which shadows the program's inside the body, so bare `this` is per-function with no special-casing.
- Membership is order-sensitive: lets register in order, so a name declared after the nested function is not in its view; fns hoist, so hoisted siblings — including the function itself — are. Out fns are fns: one declared in a body block stamps like any other and closure-reads the block's lets.
- Parameters: enclosing functions' parameters join the view, the function's own do not — the stamp precedes the parameter scope. A parameter is not a declared name, so is-forms never target one; parameter members are observable only through the view as a value.
- The view is per-function, not per-site: bare `this` inside a block outside any function reads the program view; `global.this` and `X.this` reach views by name from any depth (Naming views). A top-level function keeps the program view — its chain would list the same names, so shadowing nothing changes nothing.
- A nested function's own body bindings are not in its view — they are declared deeper; the `this.x` desugar reaches them through JS closures, and the desugar and the view never meet.

### Moves

- Arrays and structs are singly owned: every transfer point — a `let` initializer, an identifier assignment, or a call argument — moves the source into the destination. Scalars alias and references copy; a moved binding holds nothing.
- Every use of a moved binding — a read, a borrow, a place, or a pass — is a compile error naming where it moved and the destination. Only a whole reassignment under `let mut` revives it; an element or field write never does.
- A transfer that would move a value a live binding borrows is rejected, naming the borrow: the moved binding holds nothing, and the borrow would read or write storage the move took. A borrow dies with its block, so a block-local borrow blocks only while it lives.
- Moves follow binding identity: a transfer inside a block moves the outer binding for the rest of its scope — Rust-style — and the destination carries the source's kind metadata (array kind, struct name), so the next hop sees a movable source.
- A call names its callee as the destination; a non-identifier callee names none.
- Only transfers the checker can name move: a source through a dereference or a field target, a call-initialized binding whose kind it cannot see, or a member read through the scope view leaves the source alive — the kinds-through-names family.

### Uninitialized declarations

- A let declaration may omit its initializer — `let x : I32;` — and the annotation is then required: a declaration written without both is a parse error carrying the name, its offset, and the rule, for its type cannot be inferred from a value that does not exist.
- The binding starts uninitialized. Its **first assignment initializes it** and needs no `let mut` — that assignment is its initialization; every assignment after it follows the mut rule. The flag is tracked textually like the moved machinery: an assignment inside a branch counts even if the branch may not run at runtime.
- Every use standing before the initializing assignment is the read-before-assignment defect — a read, a borrow, a place, or a transfer, as the moved machinery makes it — and the value of the initializing assignment stands before the assignment, so a self-read (`x = x + 1`) is the defect too.
- The declaration's metadata comes from the annotation: a specific integer pins the tag, an array annotation decides the element kind, a struct annotation the struct name. String-ness, the function declaration, and the instantiation metadata follow the initializing assignment like any assignment.
- Emission writes the declaration as `let x = undefined;` under a targeted prefer-const disable — the disable carries a never-assigned declaration past the rule, and an assigned one sees the unused disable as warning residue. A never-assigned declaration reads undefined through a view or record getter: the engine's TDZ error belongs to a binding not yet declared, not one declared without a value.

### Out bindings

- `out` is a contextual keyword with three admitted positions: in a function, module, or object body's statement list it marks `let` or `fn` declarations — a function body returns a record of exactly its out bindings as members, not the extended scope view, an object's out declarations are its record's members (Object record), and a module body's out declarations are its record's members, the record being the module's export surface (Module sets); inside a namespace body it marks a struct, type alias, fn, or object declaration exported from the namespace (Namespace visibility). Every other position keeps `out` a plain identifier: top level, nested blocks, while and if bodies, and before anything the position does not admit.
- A parenthesized block body (`=> ({ ... })`) goes through the expression grammar and is not a function body for this purpose: `out` stays an identifier there.
- The two meanings compose on one declaration: a namespaced `out fn` whose body declares out bindings at its top level returns its record like any other fn — the export marker says nothing of the body.
- `out` never shadows the identifier: a binding, parameter, fn, or field named `out` works unchanged beside the keyword.

### Out record

- The record reads its bindings live through one lazy getter per out binding, in declaration order, under the raw identifier names — the scope-view shape — so a member read through the record is not a transfer point.
- An out fn's getter returns its hoisted declaration: the member is callable through the record (`foo().get()`), and a fn value is never a move source — moves otherwise apply inside the body as they do to any binding.
- The body's final expression must still exist and is checked; its emitted code evaluates and discards the value — side effects preserved — and the record replaces it.
- A record is no Tuff type: the return is never inferred, so a call to an out body is an untagged value — operator operands suit it, Bool and Str bind it, integer/array/struct checks reject it — and an explicit return annotation on an out body is a compile error: omit it or move the bindings.

### Record promise

- A `: X` return annotation whose X names a declared fn is a record-return promise: the prepass admits the name at the return annotation only, the checker owns its validity — X must resolve to a fn declaration whose body declares out bindings, or the annotation is a compile error — and the body value is then neither checked nor typed, like Void, since a record is no Tuff type. The promise is loose by design: `: X => 5` is accepted and 5 flows, because the checker cannot check that a body is a record, and membership is not gated — a non-member carrying the promise is accepted too, its body flowing as written.
- Inside X's out fn member, `X.this` reads X's record: the same lazy getters the record fn returns, inlined where the member stands — fresh per read, live through the closure, getters without setters, so the record cannot be written through. The rule is the innermost fn's membership: an unannotated member reads the record too, a plain fn nested in the member keeps its view, and a member of a member reads its own enclosing record.

### Member exposure

- `X is F` is legal when F is a bare name some `let` or `fn` declares, at any scope — the one exception to type positions demanding a struct or alias; a parameter or field name legalizes no target, and a namespaced declaration is no target either — the form names a declaration by the bare name it is read with, though a qualified struct name keeps its brand check (Namespaces). A block-local name is legal too, though false unless the operand happens to expose it.
- A struct name keeps its brand check and an alias name resolves away before checking, so a declared name never displaces an existing type meaning: the form fires only where the bare target was previously an unknown-struct error.
- The check is an own-property question on the operand: the view exposes the declarations it lists — every top-level `let` and `fn` at top level, its scope chain's names when nested — an out record exposes its bindings, a struct value exposes its fields. Numbers, strings, booleans, and function values expose nothing, and an engine own property counts like any other — an array's `length` is a member.
- The question is existence, not value: the view's lazy getters are never invoked, so an uninitialized name exposes without the TDZ error a member read raises, and the operand is bound once, side effects preserved.
- The form adds no kind rule: the check stays untypeable, suits every kind, and its `is` body rides the existing untypeable-body allowance; the boolean result maps to the exit code like any other.

### Generics

- A type parameter list stands between the fn name and the parameter list — `fn pass<T>(value : T)` — between a struct's name and its field list — `struct Box<T> { value : T }` — and between a type alias's name and its equals — `type Option<T> = Some<T>` — comma-separated bare names, with no bounds and no defaults.
- A type parameter is a type only inside its own declaration's annotations — a fn's parameter and return annotations, a struct's field list, a type alias's target: the prepass exempts those names from the struct demand, and a T-annotated parameter records no struct, so member reads through it stay unchecked like any other untypeable annotation. Every other annotation position still demands a resolvable type — a body `let` or a function type carrying T is an unknown-struct error, and an array element or reference pointee rejects the name at parse time.
- The `: T` return annotation is the generic promise, the third of the annotation family beside Void and the record promise: the body value is neither checked nor typed at the declaration — each call site's instantiation types it instead.
- Type parameters ride any fn, an out fn member of a record included: the record machinery knows nothing of them, and the member instantiates like any other generic call.

### Instantiation

- A call's type arguments parse by speculation: `<` commits only when a base-type list closes with `>` immediately followed by `(`, and otherwise stays the comparison operator. The greedy misread is inherent to the unparenthesized form — `x < y > (x)` reads as a call, not a comparison — so a program written with that shape fails loudly or compiles to a call the author did not write.
- Explicit type arguments supply exactly one per declared parameter, or none at all — a count mismatch is a compile error — and each must be a concrete type name: an integer name, Bool, Str, or a struct the program declares. Another fn's type parameter forwards as nothing, and an array or reference type instantiates nothing.
- Without type arguments, the first argument at a type-parameter position infers it — its tag when it carries one, else its kind mapped to a name (Bool, Str, Int), an array literal inferring its element type and length. A value the checker cannot type — a struct value, a call to an unannotated fn — infers nothing.
- The arguments then check against the substituted signature. A parameter no argument resolved stays unresolved: its positions are unchecked like any other untypeable annotation, and the call stays untagged.

### Stamps and erasure

- Substitution produces fresh nodes — the declaration's own types are never mutated — so one declaration serves every instantiation.
- The checker stamps the substituted return on the call once the substitution resolved every type parameter inside it, and the tag, kind, and inference readers take the stamp in preference to the declaration's return type.
- The runtime erasure is unchanged — a generic runs as the plain function it declares, its emitted type parameters and parameter annotations TypeScript metadata transpilation strips (Emitted types) — and a fn value carries its declaration's type parameters, so `let f = id; f<I32>(5)` instantiates like the direct call.

### Struct type parameters

- The list instantiates at every literal: a type-argument list stands between the struct name and the braces — `Box<I32> { value : 5 }` — and parses by the same speculation as a call's, `<` committing only when the list closes with `>` immediately followed by `{`; otherwise the identifier stands and `<` stays the comparison, so the greedy misread extends to literals — `x < y > { ... }` reads as a literal whose name is no struct.
- Explicit type arguments validate exactly as a call's: one concrete type name per parameter, a count mismatch a compile error, another declaration's parameter forwarding as nothing — the error's advice names the literal's inference, from its field initializers.
- Without type arguments, each parameter infers from the field initializers: the first field declaring a parameter infers it — declaration-driven, so a parameter's place in the list is no matter — by the same tag-then-kind rule, and an initializer the checker cannot type leaves the parameter unresolved.
- A field whose substituted type still contains an unresolved parameter stays unchecked, like any other untypeable position, and the stamp's place stands undefined.

### Instantiated field reads

- The literal's stamp rides its binding: a let initialized by a generic literal carries it — annotated or not — an identifier init copies the source binding's, and a move or an assignment carries it like the struct name; a parameter or any other non-carrying init carries none.
- A member read of a struct value stamps the field's instantiated type: a plain declaration stamps the field's declared type — so a field read now satisfies an annotation its type fits, where the read was once untagged — and a generic declaration substitutes through the object's instantiation. A read whose substitution left a parameter unresolved, or whose object carries no instantiation — a call, a member read, a parameter of a generic struct — stays untagged.
- The tag and kind readers take the stamp: Bool and Str annotations bind the read, an integer annotation accepts an integer-tagged field, and operand checks see the field's kind — a string field under arithmetic fails at check time where the lenient untagged rule once passed it to runtime.
- Annotations carry type arguments where a struct name stands — a field's type, a let, a fn parameter or return, an alias target, an is-check target — so nested generic fields are expressible: `b : Box<I32>` initialized by a `Box<I32>` literal. The list parses in type position with no follow token — type position holds no comparison for `<` to be — and a failed scan restores the position, keeping `p is P < q` the comparison it was. The arguments reach the check and the emitted form; the reads they describe still erase — a parameter typed `Box<I32>` reads its fields untagged, its binding carrying none.
- Use-site emission is unchanged: type arguments erase, and the brand keeps the base name — `is`, the record machinery, and the executor see the plain struct.

### is checks

- `is` decides by type form. Bool, Str, and function types are always runtime shape checks — booleans and strings carry no tag, and a function value is a JavaScript function and nothing else is. The member-exposure form (`X is F`) adds its own question beside these: existence, not value (Member exposure).
- A literal type decides by value equality — the operand equals the pinned literal, strict equality, so the families never cross — and a failed equality is a false verdict, not a defect (Literal types).
- A pinned string decides by the operand's string kind and its exact character count; a global reference erases in the check, deciding as its pointee does (Global references).
- An integer check is tag-decided when the operand carries a tag — any integer tag satisfies Int — and falls back to the runtime shape, Number.isInteger, when it does not. A suffixed name is tag-decided alone: the operand's tag, collapsed to its concrete type, must equal the name, and an untagged operand satisfies no suffixed type — the check is the constant false.

### Pattern is-checks

- An is-check can carry a struct pattern — `temp is Some<I32> { value : foo }` — valid only as the entire condition of an if: the entry's names bind in the then branch's scope alone, and the is-check rejects a pattern anywhere else. The grammar is permissive — a pattern parses wherever an is-check is written — and the placement is the checker's ruling.
- Each entry is a declared field's name, a colon, and the one name it binds — binding names only: a literal value or a nested pattern at the binding position is a parse defect guiding to the name form. The entries comma-separate, and the trailing semicolon is optional — the freedom struct literals have.
- The checker validates the target as a declared struct, each entry as a declared field, and the bindings as distinct names; each binding's record mirrors a parameter's — the instantiated field type pins the tag, boxes a reference-typed field, and erases where the operand carries no instantiation. The then branch is checked inside a scope of the bindings, pushed and popped unconditionally like a block's; the else branch walks outside, where a binding is the unknown name it always was.
- The emitter desugars to the match arm's shape: the operand binds once to `$is`, the brand decides as the struct is-check's, the success path declares each binding from `$is`'s field and returns the then branch, and the failure path returns the alternative — an IIFE that wraps itself.

### Struct match cases

- A match case's pattern can be a struct case — `case Some<I32> { value : foo } => foo;` — the struct name with its optional type arguments, and optional field entries the is-pattern's rule for rule. A case stands bare too (`case None<I32>`); the entries' names bind in the case body's scope, pushed and popped per case like an is-pattern's, and a sibling case never sees them.
- The target joins the type machinery: an alias target resolves to the struct it stands for in the resolve pass, the validate pass demands a struct or alias reachable where it stands — the exposure exception is the is-check's alone — and the case's type arguments gate exactly as an is-check's do: the count against the declaration, each argument against the scrutinee's instantiation, and erasure when the scrutinee carries none.
- The wildcard requirement gains a coverage path: a match is exhaustive when every member of the scrutinee's resolved annotation names a struct and some case names each member — names decide, type arguments erasing as the brand does. An annotation carrying a non-struct member or a type name, and a scrutinee whose annotation is invisible, decide nothing, and the _ case stays required. Booleans keep their true-and-false coverage.
- The emitter gives the case its arm inside the match IIFE: the brand decides as the struct is-check's, the success path declares each binding from `$match`'s field and returns the body, and the next case decides after it.

### The compile-time layer

- A struct target carries optional type arguments, and the checker gates them at compile time: the count against the declaration — one per parameter or none at all — then each argument against the operand's known instantiation, read with the Int rule the annotations use, so an I32 instantiation satisfies an Int argument. An operand carrying no instantiation — a call, a member read, a plain literal, an unknown name — or one leaving a parameter unresolved falls back to erasure: the check compiles and the brand decides, as the bare target's does.
- A tag is known when the checker can type the operand: literals, stamped bindings, arithmetic over tagged operands, field reads carrying their field's stamp, and calls whose callee is a declared fn or a let-bound fn value, its return annotation or inference deciding. A call through a record member resolves no tag — a suffixed check on one is the constant false while an Int check rides the shape fallback.
- A pure operand may be dropped in favor of its constant verdict; an impure one keeps its evaluation in comma form — the verdict decides without losing side effects.

## Structure

Dependency direction: `src/index.ts` → `src/compiler/` and `src/runtime/`; everything → `src/types.ts`. `src/index.ts` only orchestrates: parse → check → emit → execute → map the value to `Result`. `executeTuff` runs one program; `executeTuffModules` extends the same orchestration to a `::`-keyed module set — the entry's source runs as a program, the other modules compile into records of their out declarations that qualified paths read through a gated member, and defects are attributed to their module (Module sets). The checker prepares the type tables and resolves aliases in place before checking.

The compiler stage boundary is semantic: a program is rejected at the earliest stage that can see the defect (parse, names, references, types), never by an accidental runtime throw.

All TypeScript lives under `src/`; the repo's `.tuff` sources live under `tuff/` — `sample.tuff`, the sample program, and the generated `sample.ts` the CLI writes beside it.

### Modules

- `src/types.ts` — `Result`, `Ok`/`Err`, the `ok`/`err` constructors, and the error interface (rename to `TuffError`; see Future Work).
- `src/compiler/ast.ts`, `src/compiler/kinds.ts` — the AST node interfaces; element kinds, operator tables, operand-kind checks, and the annotation pins — the tag slot and string-ness a literal type carries (Literal kinds).
- `src/compiler/namespace.ts` — the qualified-name convention in one leaf: the `::` join of a path's segments into the one name the tables key, the qualifier a qualified name's path declares, the qualifiedness test, and the `$`-mapped emitted name. The parser, the type tables, the checker, and the emitter consult it, so no stage re-derives the convention by string test; declarations carry their namespace path as a segment field (ast.ts).
- `src/compiler/scopes.ts`, `src/compiler/annotations.ts` — the scope/binding model — the binding, its lookups, the move mark, the string and callable tests, and the host names the runtime provides — and the annotation checks; the annotations' reference and pointee cluster, with the defect-text renderer and literal reading the pointee chain draws on, lives in `src/compiler/check/check-pointees.ts`.

### Lexer and parser

- `src/compiler/lexer.ts`, `src/compiler/parse/parser.ts` — the tokenizer (`::` punctuation among the operators; `//` line and `/* */` block comments skipped as trivia — the first `*/` closes, they do not nest) and the recursive-descent parser producing the AST, desugaring the `this.` prefix, the `global.this` and `X.this` forms as it parses, reading a literal token in type position as its literal type (Literal types), joining qualified paths through the namespace module, and stamping namespace bodies, their declarations' namespace paths, and their `out` exports; internal failures are `Result` values, converted to `Err` at the exported boundary.
- The parser family groups into `src/compiler/parse/`: `parser-state.ts` owns the position in the token list, the token plumbing, and the numeric-literal reader every production family shares, `parser-types.ts` holds the type productions as a factory over the state, `parser-type-decls.ts` holds the struct and type-alias declarations as a factory over the state and the type productions, `parser-expressions.ts` holds the expression productions as a factory over the state — the expression family reaches the type productions through the type factory's returned object, takes the statement-block parser injected as a parameter for block expressions, and wires the match factory over the state, the type productions, and its own expression dispatcher injected — `parser-match.ts` holds the match, case, and pattern productions as a factory over the state, the type productions, and the expression dispatcher injected as a parameter, the injection that breaks the match ↔ expression cycle, and no family reaches back — and the parser itself keeps the statement productions and the program and module entries.

### The type tables

- `src/compiler/tables/` — the program-wide type tables and the namespace visibility: `structs.ts` collects every struct, alias, and namespace path, verifies every type name resolves and every qualified name resolves where it stands, resolves alias uses in place, and resolves the struct an expression is; one exhaustive shared walk lives in `traversal.ts` and serves the passes, with the enclosing-namespace stack threaded through it as a parameter rather than held as module state. `visibility.ts` holds the visibility machinery the traversal feeds — the private-name collection and the reachability gate, as the validate pass's two node validators — asking the tables' membership as injected predicates, so the module names no table type and the file-level graph stays acyclic.

### Stages

The pipeline's stages and the entry that runs them:

#### The check family

- `src/compiler/check/checker.ts` — program and statement checking: scope tracking, name resolution, mutability, escape, function declarations and their namespaced hoisting, object declarations registering where they stand, and the statement productions; the fn declaration's checking — its parameter scope, scope-view stamp, record promise, return inference, and return check — lives in `check-function.ts`, which takes the expression dispatcher injected as a parameter.
- `src/compiler/check/check-function.ts` — the function declaration's body checked in the scope of its parameters: the reference and array annotations each parameter binds, the scope-chain view stamp the declaration point decides — host names, qualified names, and object names excluded — the record promise a `: X` return annotation makes, the return type inferred for an omitted annotation, and the body checked against a present one; it recurses through the expression dispatcher injected as a parameter — the statement checker's own — keeping the check family's graph acyclic.
- `src/compiler/check/check-expressions.ts` — the expression dispatcher and its per-kind module-level helpers; the factory wires the statement checker and function registrar into a checker context threaded through the helpers that recurse through the dispatcher or check a block's statements (the block-expression bridge), and the context carries the dispatcher the pattern checks recurse through, keeping the graph acyclic.
- `src/compiler/check/check-assignments.ts` — the assignment family: the assign expression's check, the place it writes through — a dereference, an identifier, an index, or a member target — and the binding updates the assign implies, the move it marks and the definite assignment it records, beside the place-failure vocabulary the borrow and dereference checks import; it recurses through the expression dispatcher injected as a parameter and takes the dispatcher's type from the pattern module, keeping the check family's graph acyclic.
- `src/compiler/check/check-patterns.ts` — the pattern-driven checks: the is-pattern as an if condition, a match's struct cases and the coverage they decide, the bare is-check, and the type-argument gate the three share; it recurses through the expression dispatcher injected as a parameter — the factory's closure, the injection discipline of the block-expression bridge — and imports only leaf modules, keeping the check family's graph acyclic.
- `src/compiler/check/check-calls.ts` — the call family: the callee and arguments walk, the identifier callee's signature check — arity and argument types, whether the name resolves to a declared fn or a binding carrying a function value — and the generic call's instantiation from type arguments or inference, its arguments checked against the substituted signature; it recurses through the expression dispatcher injected as a parameter, keeping the check family's graph acyclic.
- `src/compiler/check/check-references.ts` — the reference expressions: the borrow — `&mut` requiring a let mut variable target, `&` walking its operand and recording the reference it creates — and the dereference, whose operand's value must carry a reference; both recurse through the expression dispatcher injected as a parameter, the injection discipline of the call family, keeping the check family's graph acyclic.
- `src/compiler/check/check-access.ts` — the member and index accesses: the object walk, a string value's one member (length), the module record's member gated by the export list, and a struct value's field read stamped with its instantiated type; both recurse through the expression dispatcher injected as a parameter, keeping the check family's graph acyclic.
- `src/compiler/check/generics.ts` — the generics' pure machinery: the instantiation result, type-argument substitution (fresh nodes — declarations are never mutated), struct-literal instantiation, inference from arguments or struct field initializers, type-argument validity, and a member read's field substitution. It imports only leaf modules (ast types, kinds, scopes, structs), keeping the check family's graph acyclic.
- `src/compiler/check/check-pointees.ts` — the reference and pointee cluster the annotation checks delegate to: the pointee chain — a type-name pointee against the pointee's tag, an array pointee against the site's array kind, a pinned-string pointee against the site's string kind and a literal borrow's length, a nested reference pointee resolved through the site, a global pointee erased — with the pointee tag and site resolution beneath it and the defect-text renderer and literal reading it draws on. The annotations module imports its chain and readers; it imports only leaf modules (ast types, kinds, scopes), keeping the file-level graph acyclic.
#### The emit family

- `src/compiler/emit/emitter.ts` — AST to JavaScript function body: the program and module entries, the view scaffolding — emitted only when the program's own reads consume it, a scan mirroring the emission's view routing deciding — and the statement emission: the declarations, blocks, and loops a statement list holds, an object's one-instance machinery (Objects), and the out-record function. The expression emission lives in `expression-emission.ts`. The same scan collects the type declarations the emitted annotations name — Emitted types. Its alignment to the generated code's lint rules is the gate section's subject. The emitter family groups into `src/compiler/emit/`.
- `src/compiler/emit/expression-emission.ts` — the expression emission, built as a factory over the statement-list emitter injected as a parameter — the injection that breaks the expression ↔ statement cycle without an import: a block expression's IIFE reaches the statement emission through it. The factory holds the flat exhaustive dispatcher every expression kind's case hangs from — references box as `{ value }`, an index through a reference auto-derefs the box, struct values are plain objects carrying a hidden name brand — the reference-box reads the equality and index cases reach through, and the check-emission wiring the is and pattern-is cases reach, the dispatcher injecting itself into the check emission's factory, the discipline the emitter family's factories set.
- `src/compiler/emit/view-scan.ts` — the view scan: a walker mirroring the emission's own view routing — which view a surviving bare `this` read reaches, whether `$global` is consumed, which nested declaration's stamped view is reached — collecting the type declarations the emitted annotations name and raising the box-interface flag, and owning the out-binding list the record fn's return, a member's `X.this` read, and the scan's interception mirror share.
- `src/compiler/emit/emitted-types.ts` — the annotation mapping the emitted fn signatures and struct interfaces carry (Emitted types): a Tuff type name, array, length-pinned string, reference, function type, struct, and literal type mapped to its TypeScript counterpart — the struct's generality resolved through the scan-collected declarations the module holds and emitProgram and emitModule set before the statements emit — and a literal's pinned value to its JavaScript form.
- `src/compiler/emit/emission-env.ts` — the emission's shared environment: the tagged binding a name resolves to — its tag, the binding it borrows from, its pinned tag, and its reference-ness — the tag and fn-declaration environments keyed beside them, the lookups the statement emission and the is-check family both read, and the pass state beside them: the object-getter map the record form routes names through — cleared between programs — and the fn frames a member's `X.this` reads its record through.
- `src/compiler/emit/precedence.ts` — the precedence tiers emission respects, mirroring the parser's table, and the wrap rules: a subexpression wraps only where its tier is looser than the slot's minimum requires, and an object literal only at a statement start, where a bare brace would read as a block.
- `src/compiler/emit/check-emission.ts` — the is-check family: the type checks an is emission decides by — the runtime shape table, the tag checks, the reference pointee's, and the purity verdict — and the struct-pattern if form, built as a factory over the expression emitter injected as a parameter, the injection discipline of the block-expression bridge, keeping the emitter family's graph acyclic.
#### The runtime

- `src/runtime/` — `host.ts` (`process` stub, `args`) and `executor.ts` (lints the emitted code against the project's own ESLint rules before it runs the code with the host bindings).

### Emitted types

- The lint gate holds the generated code to the project's rules, and one demands an explicit parameter annotation on function declarations, variable-bound functions, and methods — the shapes emission declares; the wrapper's bare arrow is outside the rule's reach. Every fn signature — a declaration's or an out fn member's — emits its mapped parameter list, and a fn's type parameters emit as TypeScript generics beside the name.
- The mapping: every integer name and `Int` to `number`, `Bool` and `Str` to `boolean` and `string`, an array to a plain `T[]` — its length a Tuff-level guarantee the annotation does not need — a length-pinned string to `string`, its length the same kind of guarantee, a reference to the `$TuffRef` box interface, a global reference to its pointee's (Global references), a struct to its interface name, a generic struct annotated bare to its `unknown`-parameter form, a function type to its TypeScript form, and a literal type to its TypeScript literal — the character pin's code point, the numeric suffix stripped as under every integer name. A qualified name's `::` maps to `$` in every emitted name — the interface, the fn, the call site alike — and the `$struct` brand keeps the qualified name. The enclosing declaration's own type parameters pass through by name.
- The scan collects every struct declaration — at any statement position, its name program-wide, the checker rejecting a duplicate — and emitProgram hoists one interface per declaration ahead of the view scaffolding: the `$struct` brand member its literals carry, its fields mapped through the declaration's own type parameters. The `$TuffRef<T>` interface joins them when any fn parameter or struct field annotation carries a reference, function types recursing.
- What emission does not emit: `let` and return annotations — inference covers them — use-site type arguments, and array lengths. Transpilation strips all of it: the runtime sees the plain code emission always produced.

### Entries

- `src/index.ts` — the public API: `executeTuff` parses, checks, emits, and runs a program in-process, mapping its value to a `Result`; `executeTuffModules` compiles a `::`-keyed module set and runs its entry module — the entry's source parses as a program, the other modules compile into records of out declarations that qualified paths read through a gated member, and defects are attributed to their modules (Module sets) — mapping the entry's value the way `executeTuff` maps a program's; `compileTuff` stops at emission and wraps the body in the self-running template the CLI writes.
- The artifact is self-contained by construction: a recording process stub and argument vector mirroring `src/runtime/host.ts`, its value mapped to an exit code the way `executeTuff` maps it, and a header disabling the four rules the lint gate exempts — inside the tree that keeps `eslint .` error-free, the unused-disable warnings (severity 1) the accepted residue. Its type-cleanliness is best-effort: an emitted body can carry shapes the project's `tsc` rejects — an index read under `noUncheckedIndexedAccess`, an assignment through a getter-only view — while bun strips types and runs it regardless.

### The CLI

- `src/cli.ts` — the compile entry in two shapes the first argument decides: a file compiles that program, a folder compiles every `.tuff` beneath it into an out directory. A file run — `bun src/cli.ts <file.tuff>` — reads the source, calls `compileTuff`, and writes the artifact beside it — a `.tuff` name swaps its extension, anything else appends `.ts` — overwriting.
- The folder run — `bun src/cli.ts <folder> <out-dir>` — walks every `.tuff` beneath the folder, subdirectories included, in sorted order, and mirrors each file's path inside the out directory, creating directories as needed — a/b/x.tuff becomes out/a/b/x.ts. A folder holding no `.tuff` files prints a note and exits 0. Every file compiles even when others fail — each failure prints the error's four fields under its path — and the run exits 1 when any file failed; a file run exits 1 on its defect, printing the same four fields under its path.

### The lint gate

- Generated code is held to the project's own rules: `executor.ts` lints the emitted body before running it — the project's flat config, the single source the command-line lint reads, under a TypeScript filename, wrapped in the function shape it runs in. A severity-2 failure becomes a four-field runtime error naming the rule and message with a count of the rest: the source checked cleanly, so the defect is in what emission produced.
- The transpile target is pinned to ESNext — the gate lints the TypeScript as emitted, and the run executes it as written rather than downleveled.
- The emitter aligns what alignment reaches: non-mut bindings emit as `const` (the checker rejects every reassignment), mut-let lines, discarded non-call statements, and uninitialized-let lines carry targeted disable pragmas (Uninitialized declarations), a bare `this` in a discarded position emits nothing, and fn signatures carry the mapped annotations and collected interfaces Emitted types describes.
- Four rules are exempt: `@typescript-eslint/no-unused-vars`, `no-useless-assignment`, `no-constant-binary-expression`, and `no-constant-condition` — valid Tuff shapes the emitter mirrors faithfully trip them (write-only and shadowed bindings, overwritten initializers, literal conditions and operands); the first two judge data flow no pragma reaches, and replicating the constant rules in the emitter would be a sync liability.
- The gate enforces what the config enables: a rule the config does not enable, or typescript-eslint disables for TypeScript files — base `no-undef`, for one — gates nothing, and the suite is the net for emission defects such rules would have caught. Running any program therefore carries the lint tooling as a runtime dependency.

### Size and tooling

TypeScript files and functions error past 500 effective lines (`skipBlankLines` and `skipComments`) — the limit forces splits, and each lowering split at a named seam rather than raise a number; every folder holds at most 10 direct files and subdirectories (review-enforced). New top-level concerns belong in subdirectories: `src/compiler/` grouped its check family into the `check/` subdirectory (checker, check-function, check-expressions, check-assignments, check-patterns, check-calls, check-references, check-access, check-pointees, generics — the folder at its ten-item count), parse and emit into the `parse/` and `emit/` subdirectories (parser, parser-state, parser-types, parser-type-decls, parser-expressions, parser-match; emitter, expression-emission, view-scan, emitted-types, emission-env, precedence, check-emission), and the type tables and namespace visibility into the `tables/` subdirectory (structs, visibility, traversal) — further modules group into subdirectories rather than joining the folder — and `src/test/`'s topical files group into subdirectories by responsibility at the folder's ten-file count. ESLint errors on throw statements, class declarations, inline type literals, unannotated function parameters, parentheses beyond what the position requires, exports missing JSDoc, and `null` as a type.

### Standing Warnings

None standing: `bun run lint` passes clean — every file and every function sits under the 500-effective-line limits, and the annotations' reference and pointee cluster has its module (`check/check-pointees.ts`). `bun run lint` and `bunx tsc --noEmit` gate changes.

## Potential Problems

### Coverage and reporting

- Checker coverage is partial: escape checking runs only at `let` initialization; the shape check runs before statement checking, masking inner defects; only the first defect is reported.
- Emission coverage is partial beside the rule: the equality's pointee read is one level deep — `&r == &s` over reference-recorded bindings compares the inner boxes, 0 for two borrows of one record, where `r == s` reads through the value — so the equivalence `&x == &y` behaves like `x == y` holds for plain operands alone (Reference equality).
- The duplicate-binding message misattributes runtime-provided bindings: `let process = 1` reports `process` declared twice.
- The `{ a: 1 }` test only asserts the old block heuristic's message is absent; it should pin the real parse error.
- Integer annotations reject untagged values: `a.x = a.x + 1` on a `mut` field fails — no temp-variable detour rescues it — as does `let x : I32 = arr[0]`; kinds must become visible through names. `Bool` and `Str` annotations and pointees inherit the gap in mirror: `let s : Str = x` binds when `x` is an integer, and a `*Str` pointee over an array borrow passes, because the kind machinery cannot see through names.

### Boundaries

- Robustness boundaries are uneven: `emitProgram` can throw across a module boundary, and deep nesting can overflow the stack in any stage — namespace depth joins the nesting axes — and every boundary must convert that into `Err`.
- Module record construction is eager and in map order: a module reading another's record needs the read module's key first in the set — a reversed order fails at runtime as the engine's TDZ error attributed to the entry — and a module reading its own record hits the same hole at construction time, a genuine cycle (Module sets).
- Emission holds pass state at module level — the fn frames, the object-getter map, and the scan-collected struct declarations — safe only under synchronous single-pass execution: each program's emission clears or resets the state before it emits, and an async or concurrent emitter would have to carry it per program instead of beside them.
- JavaScript reserved words stay bindable: a `let`, parameter, or `fn` name the engine will not bind (`this`, `function`, `class`) passes the checker and fails at execution as the engine's syntax error mapped to `Err(runtime)` — compile decides everything before execution, so name validation belongs to the checker. Struct fields are the exception: JavaScript allows reserved-word property names, and a field named `this` reads normally.

### Leaks

- JavaScript semantics leak through unchecked positions: indexing past a value's end or reading a member no type declares yields undefined, and a program ending in it exits 0 as if valueless; `true`/`false` are expression-position literals but not keywords elsewhere. `==` emits loose, so a cross-kind pair the kind rules pass coerces as JavaScript coerces it.
- Binding metadata — numeric tag, string-ness — follows direct assignment only; assignment through a mutable reference (`*r = v`) leaves the aliased binding's record stale, so a rule decided on the old value can still pass after the reference rebinds it. The emitter's environment carries the same staleness: rebinding a reference name updates its tag but not the variable it records borrowing, nor the reference flag — a reference name rebound to a non-reference still reads `.value` under an equality, comparing undefined-equal. The initialization flag joins the family in the stricter direction: a deref write does not flip it, so a direct read after `*r = v` is rejected although the write initialized the binding.
- A view or record getter reads a never-assigned declaration as undefined, a valueless program exiting 0.
- Indexing auto-derefs one box level only: a reference to a reference passes the checker's pointee chain, but `r[0]` indexes the inner box and yields undefined; and an index through a reference whose pointee is not an array (`p[0]` on `*I32`) reads undefined silently, though the binding's annotation says the pointee is no array. Auto-deref tracks recorded names and borrow expressions only — a reference reaching an index through a member read or a call yields undefined too.

### Names and messages

- Type-name corners: names are program-wide (a nested declaration is visible everywhere; `fn` names are not); a struct or alias may be named after a built-in type (the built-in wins — the declaration goes dead or dual); one name may be both a struct and an alias (the alias silently wins type positions); a `__proto__` field emits as a prototype assignment; and statement-start keywords are identifier tokens (`type` mis-parses at statement start).
- Getter-shaped member reads — the scope view and a record's members — return the engine's own `arguments` object for a binding named `arguments`, the getter's own `arguments` shadowing it; a binding named `eval` reads correctly.
- The `Error` interface shadows JavaScript's global; `src/runtime/executor.ts` needs a type-import alias for `instanceof Error`.
- Struct annotation failures say "initializes" even when the value is assigned, and write "a A" for a vowel-initial struct name; the immutable-place failures write "a element".
- A qualified name standing where only a bare name is admitted — a record promise's annotation, a member-exposure target — reports the unknown-struct error, which names neither the structure nor the position's rule; the message should say the form admits bare names. An object name standing where a fn or let name is admitted — the same two positions — reports the same error, naming neither the object nor the rule.

### Namespace privacy

- Privacy is per-reference, not per-signature: an exported declaration may carry a private type in its parameter or return annotation, and a value of that type escapes through it — readable from outside, though not constructible, `is`-checkable, or annotatable there. Rust rejects the shape (a private type in a public interface); Tuff admits it until the language decides otherwise.
- The reachability gate is enumeration-based: the validate pass names every position a qualified name can stand in, and a new name-carrying field on an existing expression kind escapes the gate silently — the walk's exhaustive tripwire catches new kinds, not new fields.
- Private declarations emit like any other: the artifact carries every namespaced fn under its `$`-mapped name — privacy gates references, not emission. Emission-level privacy arrives with linking (Future Work).

### Object gaps

- Calling the record — `C.this()` — is the engine's not-a-function error at runtime, where the bare name's call is a dedicated compile error: the checker knows the view form names an object and can decide the call too.

## Security Concerns

- Trust boundary: Tuff source is untrusted input. It runs through `new Function` with full Bun/Node privileges — filesystem, network, and process access are all reachable, and member access or calls on host bindings (`args.constructor`, `process.exit.constructor`) reach arbitrary JS internals. The string member restriction is a type rule, not a control: the same reach exists on any value whose type the checker cannot see — a call result, a dereference, an index, a branch, a reference, or a string bound through a block-local name. This is arbitrary code execution by design of the current stub, not a finished security model.
- Required controls (all missing): sandboxed execution (worker thread or `vm` with no ambient globals), a capability-based host API where only explicitly injected bindings (`process` stub, `args`) are reachable, and resource limits (time, memory, output size).
- Untrusted source is also untrusted parser input: the lexer and parser must tolerate adversarial input (deep recursion, huge files) without crashing the host.
- A module set is caller-supplied input like a program's: every source is untrusted exactly as a single program's is, and the entry lookup asks own-property status — a prototype key like `constructor` never reaches the compiler as source text.
- No network or model-sourced input is accepted yet; if `executeTuff` ever receives model-generated source, treat it as adversarial at every stage, including prompt-injection-shaped comments or identifiers.

## Future Work

### Language

- Track reference types through every expression position so escape errors are caught wherever a reference flows, not only at `let` initialization.
- Static types for program values, so non-integer values are rejected at compile time rather than as runtime type errors, and operator checks see each binding's kind through its name or a struct field's declared type.
- Decide indexing through a reference at compile time: the binding's annotation says whether the pointee is an array, so an index through a reference whose pointee is not one is rejected rather than silently reading undefined.
- The pointer mechanics behind a string being its own `*Str`: literals become real pointers to their data. The `*global Str` form ships as a transparent, non-boxing stand-in — checking and emission erase the qualifier — so the real static-data pointers remain future work.
- Count `length` in code points, matching character literals, so a character outside the basic multilingual plane counts once.
- Admit struct and alias names as array element and reference pointee types, so both compose into collections and references.
- Assignable places beyond a `let mut` variable's direct fields — through mutable references (`(*r).x = v`) and nested paths (`o.i.v = v`) — so mutability reaches every place a struct can be held.
- Reject JavaScript reserved words as binding names in the checker — `let`, parameter, and `fn` names the engine will not bind — so the defect is a compile error with a fix rather than an execution failure; field names stay unrestricted, as JavaScript allows reserved-word property names.

### Module boundary

- Namespace paths as the seed of a module boundary: the module set ships — `::`-keyed sources, modules compiling into records of their out declarations, qualified paths reading them through a gated member, and defects attributed to their module (Module sets) — while cross-module type positions and emission- or link-level privacy for single-file namespaces remain future work: private declarations emit under their `$`-mapped names today, so linked artifacts must enforce privacy at emission, not only at reference-check.
- A stdlib of .tuff modules under `tuff/` — the module set is already its compilation shape: qualified paths key the modules, and out declarations form their surface, so the library grows module by module.
- A check rejecting a private type in an exported declaration's signature, so the privacy boundary holds for signatures too (Potential Problems).

### Compiler and tooling

- Report multiple diagnostics per program instead of failing on the first defect.
- Thread source positions through the AST: the lexer tracks token offsets and a few parse errors name one, but AST nodes carry none, so a check defect's context is the whole source and no diagnostic can say where in the source the program stands — positions are also the order multiple diagnostics would report in.
- Rename `Error` to `TuffError` and make `kind` a union with sub-kinds (`parse`, `name`, `escape`, `type`) so callers can branch on defect class.
- Sandboxed execution with capability injection, per the Security Concerns section.
- A `test` script running `bun test`.
- A checker stamp for an uninitialized declaration's emitted line — the viewNames stamp is the precedent — so the prefer-const disable rides only the never-assigned declaration that needs it.
- Group annotation checking into its own subdirectory — `src/compiler/annotations/` — when the check family next grows: `check/` stands at its ten-item count, and the top-level annotations module reaches into `check/check-pointees.ts`, leaf-to-stage; the grouping restores the direction — the annotation checks, the pointee cluster, and the defect-text and literal readers both draw on, as three modules, the readers imported by both and importing neither, so the graph stays acyclic.

## Performance

- `new Function` compiles per call; if the API grows to run many programs, cache compiled modules keyed by source text.
- The lint gate runs the project's full rule set per execution — a few milliseconds per program, plus a one-time load of the lint stack when the runtime is imported; if executions become a REPL or many small programs, the direction is a gate that loads lazily or runs under a flag, decided with a profiler.
- Lexer, parser, checker, and emitter should be linear in source size; deep nesting risks stack overflow, so prefer an explicit work stack over deep recursion where depth is unbounded.