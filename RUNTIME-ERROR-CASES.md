# Runtime error cases for compiled programs

Each program below compiles, then fails when run: exit code 1, with the message on stderr.

```sh
bun src/cli.ts --compile case.tuff
bun case.js
```

`args[0]` is always `"program.exe"`, so `args[0].length - 11` is a zero the compiler cannot fold. A literal or foldable zero divisor is rejected at compile time.

## Division and modulo by zero

| #   | Case                              | Source                                                                                             | stderr starts with |
| --- | --------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | Divide                            | `fn f(d : I32) : I32 => 1 / d; f(0)`                                                               | `Division by zero` |
| 2   | Modulo                            | `fn f(d : I32) : I32 => 1 % d; f(0)`                                                               | `Modulo by zero`   |
| 3   | Divisor from argv (run with `""`) | `10 / args[1].length`                                                                              | `Division by zero` |
| 4   | Compound `/=`                     | `let mut d = args[0].length; d -= 11; let mut x = 1; x /= d; x`                                    | `Division by zero` |
| 5   | Compound `%=`                     | `let mut d = args[0].length; d -= 11; let mut x = 1; x %= d; x`                                    | `Modulo by zero`   |
| 6   | Array element                     | `let d = args[0].length - 11; let mut a = [1]; a[0] /= d; 0`                                       | `Division by zero` |
| 7   | Struct field                      | `struct P { mut x : I32 } fn f(d : I32) : I32 => { let mut p = P { x : 1 }; p.x /= d; p.x }; f(0)` | `Division by zero` |
| 8   | Tuple element                     | `let d = args[0].length - 11; let mut t = (1, 2); t.0 /= d; 0`                                     | `Division by zero` |

## Integer overflow

| #   | Case          | Source                                    | stderr starts with |
| --- | ------------- | ----------------------------------------- | ------------------ |
| 9   | Add           | `let a = 9007199254740991; a + 1`         | `Integer overflow` |
| 10  | Subtract      | `let a = 9007199254740991; 0 - a - 1`     | `Integer overflow` |
| 11  | Multiply      | `let a = 9007199254740991; a * 2`         | `Integer overflow` |
| 12  | Compound `+=` | `let mut a = 9007199254740991; a += 1; a` | `Integer overflow` |

## Index out of range

| #   | Case                     | Source                                        | stderr starts with               |
| --- | ------------------------ | --------------------------------------------- | -------------------------------- |
| 13  | Read past end            | `let a = [1, 2]; let i = 2; a[i]`             | `Array index 2 is out of range`  |
| 14  | Negative index           | `let a = [1, 2]; let i = 0 - 1; a[i]`         | `Array index -1 is out of range` |
| 15  | Write                    | `let mut a = [1, 2]; let i = 2; a[i] = 0; 0`  | `Array index 2 is out of range`  |
| 16  | Compound write           | `let mut a = [1, 2]; let i = 2; a[i] += 1; 0` | `Array index 2 is out of range`  |
| 17  | Through a slice          | `let a = [1, 2]; let s = &a; let i = 2; s[i]` | `Array index 2 is out of range`  |
| 18  | Missing program argument | `args[5].length`                              | `Array index 5 is out of range`  |

## Call depth

| #   | Case                | Source                                                           | stderr starts with                      |
| --- | ------------------- | ---------------------------------------------------------------- | --------------------------------------- |
| 19  | Direct recursion    | `fn f(v : I32) : I32 => f(v + 1); f(0)`                          | `Call depth exceeded (512) calling 'f'` |
| 20  | Mutual recursion    | `fn a(v : I32) : I32 => b(v); fn b(v : I32) : I32 => a(v); a(0)` | `Call depth exceeded (512) calling 'a'` |
| 21  | Just over the limit | `fn f(v : I32) : I32 => { if (v > 1) { f(v - 1); }; v }; f(513)` | `Call depth exceeded (512) calling 'f'` |

Boundary check: the program in case 21 with `f(512)` succeeds and prints `512`.

## Errors a compiled program cannot trigger

- **Loop iteration limit:** `src/compile.ts` builds the runtime with no options, so there is no iteration cap and an infinite loop hangs.
- **Internal faults:** non-array indexing, non-struct field access, unknown string member, non-scalar field write and "No match arm applied" should all be blocked by the type checker. `tests/runtime/compiled.test.ts` covers most of them by calling the runtime helpers directly.

## Missing runtime check

Narrow integer types are not range-checked at runtime (see `UNDEFINED-BEHAVIOR.md`). These exit 0 with out-of-range values:

| Source                                        | Prints       |
| --------------------------------------------- | ------------ |
| `fn f(a : I32) : I32 => a + 1; f(2147483647)` | `2147483648` |
| `fn f(a : U8) : U8 => a - 1U8; f(0U8)`        | `-1`         |
