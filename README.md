# Tuff

A memory-safe systems language: ownership and borrowing, refinement and dependent
types checked by a built-in fact solver, linear resources, unions with narrowing,
traits, closures, modules with inputs, and platform `expect`/`actual`.

- `SPECIFICATION-v0.1.0-1.md` — the language specification.
- `DEVIATIONS.md` — where the compiler deviates from or fills gaps in the spec.
- `tuffc/` — the compiler (Rust workspace): `tuff-diag`, `tuff-syntax`,
  `tuff-solver`, `tuff-check`, `tuff-cgen` (emits C), `tuffc` (CLI).
- `examples/scheduler/` — a cooperative scheduler in Tuff.

```
cd tuffc
cargo build
./target/debug/tuffc run  <root-dir> [--entry main] [--platform linux] [--format json|text]
./target/debug/tuffc check <root-dir>
./target/debug/tuffc build <root-dir> -o prog
```

A source root has `common/` and one directory per platform; module `a::b` is
`common/a/b.tuff` (plus `<platform>/a/b.tuff`). The C compiler defaults to
`clang` (`--cc`); extra C files are linked with `--link file.c`. Warning levels:
`--allow|--warn|--deny W0001`.

The scheduler example:

```
./target/debug/tuffc run ../examples/scheduler --entry app --link runtime/tuffctx.c   # exits with 5
```

Tests: `cargo test --workspace` (solver properties, parser fuzzing, ~275 spec
fixtures under `tuffc/tests/spec`, CLI behaviour, compiler fuzzing).
