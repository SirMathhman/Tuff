# Runtime error cases for compiled programs

Each program below compiles, then fails when run: exit code 1, with the message on stderr.

```sh
bun src/cli.ts --compile case.tuff
bun case.js
```

Division by zero and integer overflow cannot happen at runtime: the compiler rejects any divisor not proven nonzero, and any `+`, `-`, `*` or negation not proven to stay inside its width.

## Index out of range

| #   | Case                     | Source                                        | stderr starts with               |
| --- | ------------------------ | --------------------------------------------- | -------------------------------- |
| 1   | Read past end            | `let a = [1, 2]; let i = 2; a[i]`             | `Array index 2 is out of range`  |
| 2   | Negative index           | `let a = [1, 2]; let i = -1; a[i]`            | `Array index -1 is out of range` |
| 3   | Write                    | `let mut a = [1, 2]; let i = 2; a[i] = 0; 0`  | `Array index 2 is out of range`  |
| 4   | Compound write           | `let mut a = [1, 2]; let i = 2; a[i] /= 1; 0` | `Array index 2 is out of range`  |
| 5   | Through a slice          | `let a = [1, 2]; let s = &a; let i = 2; s[i]` | `Array index 2 is out of range`  |
| 6   | Missing program argument | `args[5].length`                              | `Array index 5 is out of range`  |

## Call depth

| #   | Case                | Source                                                                                        | stderr starts with                      |
| --- | ------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------- |
| 7   | Direct recursion    | `fn f(v : I32) : I32 => f(v); f(0)`                                                           | `Call depth exceeded (512) calling 'f'` |
| 8   | Mutual recursion    | `fn a(v : I32) : I32 => b(v); fn b(v : I32) : I32 => a(v); a(0)`                              | `Call depth exceeded (512) calling 'a'` |
| 9   | Just over the limit | `fn f(v : I32) : I32 => { if (v > 1) { if (v >= min<I32>() + 1) { f(v - 1); } }; v }; f(513)` | `Call depth exceeded (512) calling 'f'` |

Boundary check: the program in case 9 with `f(512)` succeeds and prints `512`.

## Errors a compiled program cannot trigger

- **Loop iteration limit:** `src/compile.ts` builds the runtime with no options, so there is no iteration cap and an infinite loop hangs.
- **Internal faults:** non-array indexing, non-struct field access, unknown string member, non-scalar field write and "No match arm applied" should all be blocked by the type checker. `tests/runtime/compiled.test.ts` covers most of them by calling the runtime helpers directly.
