# Runtime error cases for compiled programs

Each program below compiles, then fails when run: exit code 1, with the message on stderr.

```sh
bun src/cli.ts --compile case.tuff
bun case.js
```

Division and modulo by zero cannot happen at runtime: the compiler rejects any divisor that is not a nonzero constant written in place or an immutable variable guarded by `if (name != 0)`.

## Integer overflow

| #   | Case          | Source                                    | stderr starts with |
| --- | ------------- | ----------------------------------------- | ------------------ |
| 1   | Add           | `let a = 9007199254740991; a + 1`         | `Integer overflow` |
| 2   | Subtract      | `let a = 9007199254740991; 0 - a - 1`     | `Integer overflow` |
| 3   | Multiply      | `let a = 9007199254740991; a * 2`         | `Integer overflow` |
| 4   | Compound `+=` | `let mut a = 9007199254740991; a += 1; a` | `Integer overflow` |

## Index out of range

| #   | Case                     | Source                                        | stderr starts with               |
| --- | ------------------------ | --------------------------------------------- | -------------------------------- |
| 5   | Read past end            | `let a = [1, 2]; let i = 2; a[i]`             | `Array index 2 is out of range`  |
| 6   | Negative index           | `let a = [1, 2]; let i = 0 - 1; a[i]`         | `Array index -1 is out of range` |
| 7   | Write                    | `let mut a = [1, 2]; let i = 2; a[i] = 0; 0`  | `Array index 2 is out of range`  |
| 8   | Compound write           | `let mut a = [1, 2]; let i = 2; a[i] += 1; 0` | `Array index 2 is out of range`  |
| 9   | Through a slice          | `let a = [1, 2]; let s = &a; let i = 2; s[i]` | `Array index 2 is out of range`  |
| 10  | Missing program argument | `args[5].length`                              | `Array index 5 is out of range`  |

## Call depth

| #   | Case                | Source                                                           | stderr starts with                      |
| --- | ------------------- | ---------------------------------------------------------------- | --------------------------------------- |
| 11  | Direct recursion    | `fn f(v : I32) : I32 => f(v + 1); f(0)`                          | `Call depth exceeded (512) calling 'f'` |
| 12  | Mutual recursion    | `fn a(v : I32) : I32 => b(v); fn b(v : I32) : I32 => a(v); a(0)` | `Call depth exceeded (512) calling 'a'` |
| 13  | Just over the limit | `fn f(v : I32) : I32 => { if (v > 1) { f(v - 1); }; v }; f(513)` | `Call depth exceeded (512) calling 'f'` |

Boundary check: the program in case 13 with `f(512)` succeeds and prints `512`.

## Errors a compiled program cannot trigger

- **Loop iteration limit:** `src/compile.ts` builds the runtime with no options, so there is no iteration cap and an infinite loop hangs.
- **Internal faults:** non-array indexing, non-struct field access, unknown string member, non-scalar field write and "No match arm applied" should all be blocked by the type checker. `tests/runtime/compiled.test.ts` covers most of them by calling the runtime helpers directly.

## Missing runtime check

Narrow integer types are not range-checked at runtime (see `UNDEFINED-BEHAVIOR.md`). These exit 0 with out-of-range values:

| Source                                        | Prints       |
| --------------------------------------------- | ------------ |
| `fn f(a : I32) : I32 => a + 1; f(2147483647)` | `2147483648` |
| `fn f(a : U8) : U8 => a - 1U8; f(0U8)`        | `-1`         |
