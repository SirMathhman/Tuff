# Should-Work Cases

Tuff rejects far more programs than it runs, and most rejections are deliberate. This register collects the other direction: programs that should compile — because a document in this repository promises them, or because every similar language accepts them — and do not. It complements [UNDEFINED-BEHAVIOR.md](UNDEFINED-BEHAVIOR.md), which tracks behavior not yet pinned down, and [RUNTIME-ERROR-CASES.md](RUNTIME-ERROR-CASES.md), which tracks what can still fail at run time.

Every case ran through `executeTuff` on master at `4175967d` (2026-12-08); that entry point cross-checks the interpreter against the compiled strategy, so each result holds under both. Each fence below runs verbatim through `bun run tuff --eval` or as a file. Like the other registers, this document is living: update it as gaps close.

## Docs promise what the implementation rejects

### Duplicate and unreachable match arms pass silently

```tuff
let c : I32 = 1; match (c) { case 1 => 1; case 1 => 2; case _ => 0; }
let c : I32 = 1; match (c) { case _ => 1; case 1 => 2; }
```

Both compile; the first returns the first arm's value. The match rules say "duplicate and unreachable arms are diagnostics, never silent". No test covers either shape.

### Bool is not exhaustive with its own two cases

```tuff
let b = true; match (b) { case true => 1; case false => 0; }
```

"Match is not exhaustive", though Bool has exactly two values; even `match (true)` with both cases fails. Every accepted match in the tests and probes ends with a `_` arm, so exhaustiveness appears to mean "carries a wildcard".

### Char patterns are invalid

```tuff
let c = 'a'; match (c) { case 'a' => 1; case _ => 0; }
```

"Invalid match pattern". The rules say the pattern literal set "should span every scalar kind, `Char` included"; float patterns work, char patterns do not.

### Compound writes to fields and elements are unprovable

```tuff
struct P { mut x : I32 }; let mut p = P { x : 1 }; p.x += 1
let mut t = (1, 2); t.0 += 1
let mut a = [1, 2]; let i : USize = 0; if (i < a.length) { a[i] += 1 }
```

Each reports "Overflow of I32 is not ruled out for '+'" — the third with a fully proven index. Plain writes work on all three places (`p.x = 9`, `t.0 = 5`, a guarded `a[i] = 9`); compound forms die because guards cannot name fields, elements, or dereferences, so no proof exists. The Tuples section promises `t.0 += 1` beside `mut`, and Statements and values says every place that accepts `=` accepts the compound operators — while UNDEFINED-BEHAVIOR.md concedes compound `+`, `-`, `*` on these places "can never be proven". One of the two has to give: soften the promise, or teach proofs to name composite places.

## Basic programs that do not compile

Two rules drive every case here: an initializer's value never narrows a variable, and guards are matched by fixed written shapes, so equivalent conditions prove nothing. The workarounds exist and are tested, but each is longer than the program it fixes.

### Constant lets prove no arithmetic

```tuff
let a = 1; let b = 2; a + b
```

"Overflow of I32 is not ruled out for '+'" at every width — I32, I8, USize, suffixed, and annotated alike. The literal form `1 + 2` works, and an enclosing guard proves the let form (`if (a <= max<I32>() - b) { a + b } else { 0 }`), but binding numbers to variables before adding them is the default way to write arithmetic.

### The same shape fails differently at narrow widths

```tuff
let a : I8 = 100; let b : I8 = 100; a + b
```

"Constant 200 does not fit I8". The constant fold range-checks its result, yet a fold that fits still does not satisfy the overflow proof (`let a : I8 = 1; let b : I8 = 2; a + b` reports the overflow instead). One rule, two error messages, depending on width.

### Loop counters and accumulators need explicit guards

```tuff
let mut n : USize = 0; for (x in [1, 2, 3]) { n += 1 }
let mut n : USize = 0; while (true) { n += 1; if (n >= 4) { break } }
let mut s = 0; for (x in [1, 2, 3]) { s += x }
```

All three report "Overflow ... is not ruled out". The loops section proves the loop's internal index "by construction, so no guard applies", but the user's counter gets nothing, and the guard in the second loop lands after the increment it should justify. `while (n < 4) { n += 1 }` and `if (n < max<USize>() - 1) { n += 1 }` pass, and the prelude's plus, minus, and times helpers exist for the rest — but summing is the canonical loop program in any language.

### Else branches do not inherit negation

```tuff
let n : USize = 5; if (n == 0) { 0 } else { n - 1 }
```

"Overflow of USize is not ruled out for '-'", while the flipped form `if (n != 0) { n - 1 } else { 0 }` proves. Guards bind the then branch only, so the natural recursive shape — base case on `== 0`, recursion in the else — must be written inverted.

### Constant and literal indices still need proofs

```tuff
let a = [1, 2, 3]; let i : USize = 1; a[i]
let a = [1, 2]; let s : *[I32] = &a; s[0]
```

"Index is not proven inside the array or slice" for both. Only a literal index written in place (`a[1]`) or a guarded variable (`if (i < a.length) { a[i] } else { 0 }`) is proven; an initializer never narrows, and unsuffixed `let i = 1` fails on width first ("Array index has type I32"). For slices, `if (0USize < s.length) { s[0] } else { 0 }` passes; Rust, Go, C, and Zig make a literal slice index always type-legal.

## Works in similar languages, missing here

### The expression grammar carries no logic

```tuff
let a = true; let b = false; if (a && b) { 1 } else { 0 }
```

`&&`, `||`, and `!` are syntax errors, and `&` joins conditions only inside type refinements — `if (a & b)` fails to parse too. There is no way to write AND, OR, or NOT in an expression; only nested ifs remain.

### There are no bitwise or shift operators

```tuff
1 << 3
```

"Unexpected token". C, Rust, Go, Zig, and Python all have bitwise and shift operators, and the stm32 sketch in scratch/scratch.tuff is written around them.

### Strings stop at `.length`

```tuff
let s = "hello"; s[0]
let s = "hello"; s[1:3]
let s = "foo" + "bar"
let mut n : USize = 0; for (c in "hello") { n = n }
```

Indexing answers "Only arrays and slices can be indexed", slicing is a parse error, `+` rejects a `&Str` operand, and iteration answers "Only arrays and slices can be iterated". Future Work item 1 defers indexing, slicing, and iteration until member reads become typed places; concatenation is not promised anywhere.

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

### Functions are values only by bare name

```tuff
let f = (x : I32) => x
```

A parse failure ("Expected closing parenthesis"). Function values pass, return, store, and compare — but only as bare names; there is no anonymous-function syntax, and function bodies capture no enclosing locals, a deliberate isolation. Closures are standard in similar languages.

### Small syntax gaps

```tuff
let x = c ? 1 : 2
fn f(mut x : I32) => x
let café = 1
```

"Unexpected character" for each: the ternary operator, the mutable parameter, and the Unicode identifier.

## Deliberate rejections, for the record

These fail by decision, not by gap; they are listed so this register is not read as a bug list.

- Arithmetic without a proof: C and Go wrap, Rust panics or wraps, Tuff refuses to compile.
- Mixed-width operands, `-1U8`, char arithmetic, string ordering, and chained comparisons.
- Constant division or modulo by zero, floats included: IEEE would yield Infinity or NaN, and the fold decision rejects it everywhere.
- References escaping their frame (`type.referenceEscape`), immutable parameters, and bodies that capture nothing.
- `args` indices guarded like any other slice.

## Misleading diagnostics on deliberate rejections

Two rejections are deliberate, but their messages describe something that is not wrong: `id<[I32; 2]>([1, 2])` answers "Expected ',' or ']' in the array literal" where the rule is that type arguments are bare names only; and `id<(I32, I32)>((1, 2))` answers "Chained comparison". A host branching on diagnostic codes is unaffected; a human reading these is sent after the wrong problem.
