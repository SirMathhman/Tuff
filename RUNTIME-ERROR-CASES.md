# Runtime error cases for compiled programs

No program fails at run time over a logic error any more: division by zero, integer overflow, and out-of-range indices are all rejected before the program compiles, so `--compile` exits 1 with a diagnostic and no JavaScript is written.

```sh
bun src/cli.ts --compile case.tuff
bun case.js
```

The only failures left are those rejections and host resource exhaustion: the language sets no limits, so unbounded work runs until the host runs out.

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

## Errors a compiled program cannot trigger

- **Unbounded work:** there is no call-depth cap and no iteration limit, so runaway recursion and infinite loops run until the host's stack or time runs out. Bounding them belongs to the host, not the language.
- **Internal faults:** non-array indexing, non-struct field access, unknown string member, non-scalar field write and "No match arm applied" are all blocked by the type checker, and the generated code carries no branches for them. The array and field helpers no longer exist, so a checker regression surfaces as raw JavaScript misbehavior in the generated code instead of an assertion internal fault; the test suite is the tripwire that catches it.
