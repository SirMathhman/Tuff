# Runtime error cases for compiled programs

Each program below compiles, then fails when run: exit code 1, with the message on stderr.

```sh
bun src/cli.ts --compile case.tuff
bun case.js
```

Division by zero and integer overflow cannot happen at runtime: the compiler rejects any divisor not proven nonzero, and any `+`, `-`, `*` or negation not proven to stay inside its width.

## Index out of range

No index fails at run time: every index must be proven inside its array or slice before the program compiles, so these programs are rejected with `type.indexOutOfBounds` instead of compiling.

| #   | Case                     | Source                                                         | Error starts with                               |
| --- | ------------------------ | -------------------------------------------------------------- | ----------------------------------------------- |
| 1   | Literal past end         | `let a = [1, 2]; a[2]`                                         | `Index 2 is out of range for [I32; 2]`          |
| 2   | Computed past end        | `let a = [1, 2]; let i : USize = 2; a[i]`                      | `Index is not proven inside the array or slice` |
| 3   | Write                    | `let mut a = [1, 2]; let i : USize = 2; a[i] = 0; 0`           | `Index is not proven inside the array or slice` |
| 4   | Compound write           | `let mut a = [1, 2]; let i : USize = 2; a[i] /= 1; 0`          | `Index is not proven inside the array or slice` |
| 5   | Unguarded slice          | `let a = [1, 2]; let s : *[I32] = &a; let i : USize = 2; s[i]` | `Index is not proven inside the array or slice` |
| 6   | Missing program argument | `args[5].length`                                               | `Index is not proven inside the array or slice` |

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
