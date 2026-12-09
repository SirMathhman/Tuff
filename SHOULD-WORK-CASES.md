# Should-Work Cases

Tuff rejects far more programs than it runs, and most rejections are deliberate. This register collects the other direction: programs that should compile — because a document in this repository promises them, or because every similar language accepts them — and do not. It complements [UNDEFINED-BEHAVIOR.md](UNDEFINED-BEHAVIOR.md), which tracks behavior not yet pinned down, and [RUNTIME-ERROR-CASES.md](RUNTIME-ERROR-CASES.md), which tracks what can still fail at run time.

Every case ran through `executeTuff` on master at `c1504fdf` (2026-12-08); that entry point cross-checks the interpreter against the compiled strategy, so each result holds under both. Each fence below runs verbatim through `bun run tuff --eval` or as a file. Like the other registers, this document is living: update it as gaps close.

## Docs promise what the implementation rejects

### Compound writes to fields and elements are unprovable

```tuff
struct P { mut x : I32 }; let mut p = P { x : 1 }; p.x += 1
let mut t = (1, 2); t.0 += 1
let mut a = [1, 2]; let i : USize = 0; if (i < a.length) { a[i] += 1 }
```

Each reports "Overflow of I32 is not ruled out for '+'" — the third with a fully proven index. Plain writes work on all three places (`p.x = 9`, `t.0 = 5`, a guarded `a[i] = 9`); compound forms die because guards cannot name fields, elements, or dereferences, so no proof exists. The Tuples section promises `t.0 += 1` beside `mut`, and Statements and values says every place that accepts `=` accepts the compound operators — while UNDEFINED-BEHAVIOR.md concedes compound `+`, `-`, `*` on these places "can never be proven". One of the two has to give: soften the promise, or teach proofs to name composite places.

## Basic programs that do not compile

Guards are matched by fixed written shapes, so a mirrored condition proves nothing, and a mutable variable's initializer never proves its later values. Constants folded through immutable lets now prove on their own — operands and a guard's constant side alike; the constant-let arithmetic and index cases that used to sit here are closed. The workarounds below exist and are tested, but each is longer than the program it fixes.

### Loop counters and accumulators need explicit guards

```tuff
let mut n : USize = 0; for (x in [1, 2, 3]) { n += 1 }
let mut n : USize = 0; while (true) { n += 1; if (n >= 4) { break } }
let mut s = 0; for (x in [1, 2, 3]) { s += x }
```

All three report "Overflow ... is not ruled out". The loops section proves the loop's internal index "by construction, so no guard applies", but the user's counter gets nothing, and the guard in the second loop lands after the increment it should justify. `while (n < 4) { n += 1 }` and `if (n < max<USize>() - 1) { n += 1 }` pass, and the prelude's plus, minus, and times helpers exist for the rest — but summing is the canonical loop program in any language.

### Else branches do not inherit negation

```tuff
fn f(n : USize) : USize => if (n == 0) { 0 } else { n - 1 }
```

"Overflow of USize is not ruled out for '-'", while the flipped form `if (n != 0) { n - 1 } else { 0 }` proves. Guards bind the then branch only, so the natural recursive shape — base case on `== 0`, recursion in the else — must be written inverted. A constant `let` needs no inversion: its fold proves the else branch, so `let n : USize = 5; if (n == 0) { 0 } else { n - 1 }` compiles.

### Slice indices and unsuffixed index widths still need proofs

```tuff
let a = [1, 2]; let s : *[I32] = &a; s[0]
let a = [1, 2, 3]; let i = 1; a[i]
```

The slice index fails because a slice carries no compile-time length, even for a written-in-place literal: `if (0USize < s.length) { s[0] } else { 0 }` passes, while Rust, Go, C, and Zig make a literal slice index always type-legal. The unsuffixed array index fails on width first ("Array index has type I32"). An index folded through an immutable let now proves on its own: `let i : USize = 1; a[i]` compiles.

## Works in similar languages, missing here

### There are no bitwise or shift operators

```tuff
1 << 3
```

"Unexpected token". C, Rust, Go, Zig, and Python all have bitwise and shift operators, and the stm32 sketch in scratch/scratch.tuff is written around them.

### Strings stop at `.length` and indexing

```tuff
let s = "hello"; s[1:3]
let s = "foo" + "bar"
let mut n : USize = 0; for (c in "hello") { n = n }
```

Slicing is a parse error, `+` rejects a `&Str` operand, and iteration answers "Only arrays and slices can be iterated". Indexing used to answer "Only arrays and slices can be indexed"; a string of proven length — a `*Str[N]` pin, an immutable let folding to a literal, or a literal base — now indexes by code point, reading a `Char` at an index proven below the length. Future Work item 1 defers slicing and iteration until member reads become typed places; concatenation is not promised anywhere.

### Float literals have no exponent form

```tuff
1.0e10
```

"Unexpected token". Every language with floats writes exponents this way. Infinity is reachable only by repeated multiplication — 320 factors of 10 overflow a literal-scale F64 to Infinity — and no large literal can be written directly.

### Strings have no Unicode escapes

```tuff
let s = "a\u{1F600}b"
```

"Unknown escape sequence \u". Rust, Go, Python, and JavaScript all decode escapes of this shape; Tuff decodes only the basic set.

### Tuples cannot cross or compare

```tuff
fn g(t : (I32, I32)) : I32 => t.0
(1, 2) == (1, 2)
```

The first answers "Function 'g' cannot mention a tuple in its signature — parameters and results cross the call boundary as scalars, references, or arrays, which tuples are not yet"; the second reports `type.tupleUnsupported`. Results reject too, and a tuple return annotation does not even parse: `(I32, I32) =>` in return position reads as a function type and swallows the body's arrow. Future Work item 1 owns the lot.

### Composites cannot nest, compare, or be referenced into

```tuff
[[1, 2]]
struct P { x : I32 }; let a = [P { x : 1 }]
let a = [1, 2]; &a[0]
```

Array elements are scalars or `*Str` handles only, so nested arrays, structs in arrays, and slices in arrays reject; whole comparisons report `type.arrayUnsupported`, `type.structUnsupported`, or `type.tupleUnsupported`; `&` takes bare names only, so `&a[0]` and `&p.x` do not parse. Taking `&` of a slice binds, but the result has no value form — nested slice shapes have no construction path. Element and field addressing is the prerequisite.

### Anonymous functions exist; capture is by value only

```tuff
let mut n = 0; let f = () => n; n = 5; f()
```

`(params) [: R] => body` now parses as a lambda value in every expression position — the original bare-name-only case, `let f = (x : I32) => x`, used to fail parsing ("Expected closing parenthesis"). The body captures surrounding names by value: this program reads 0, because the copy is taken at creation, while a JavaScript-style closure reads 5. Writes and borrows of captured names refuse, references and slices cannot be captured (a string handle can — it is a value), and self-reference stays undefined: the `let` binds after its initializer. Named bodies remain isolated; live capture is the open direction.

### Small syntax gaps

```tuff
let x = c ? 1 : 2
fn f(mut x : I32) => x
let café = 1
```

The ternary operator and the Unicode identifier answer "Unexpected character"; the mutable parameter instead answers "Expected a parameter name" — `mut` lexes as a keyword, so that gap is grammatical, not lexical.

## Deliberate rejections, for the record

These fail by decision, not by gap; they are listed so this register is not read as a bug list.

- Arithmetic without a proof: C and Go wrap, Rust panics or wraps, Tuff refuses to compile.
- Mixed-width operands, `-1U8`, char arithmetic, string ordering, and chained comparisons.
- Constant division or modulo by zero, floats included: IEEE would yield Infinity or NaN, and the fold decision rejects it everywhere.
- References escaping their frame (`type.referenceEscape`), immutable parameters, and bodies that capture nothing.
- `args` indices guarded like any other slice.
- String indexing whose length nothing proves: a parameter, an unpinned mutable binding, or a call.
- Duplicate parameter names in a signature: every similar language rejects them; Tuff now does too, where named functions once tolerated them through last-binding-wins luck.

## Misleading diagnostics on deliberate rejections

Two rejections are deliberate, but their messages describe something that is not wrong: `id<[I32; 2]>([1, 2])` answers "Expected ',' or ']' in the array literal" where the rule is that type arguments are bare names only; and `id<(I32, I32)>((1, 2))` answers "Chained comparison". A host branching on diagnostic codes is unaffected; a human reading these is sent after the wrong problem.
