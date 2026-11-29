# Deviations from SPECIFICATION-v0.1.0-1.md

The implementation leads; every deviation or gap-fill is logged here and will be
folded into SPECIFICATION-v0.1.0-2.md.

1. `tuff-hir` is folded into `tuff-check` (name resolution is a module there), to keep the crate graph small.
2. Block-bodied functions (`fn f() : T => { ... }`) and match arms with block bodies may omit the trailing `;` (spec grammar requires it). The scheduler example relies on this.
3. `if`/`while`/`match`-arm bodies may be an assignment (`while (i < 3) i = i + 1;`), which the spec's own §9 examples use even though SYN-8 says assignment is a statement. The parser wraps it in a block.
4. The operand of `as` and `is` is a unary-level expression, so refinement types in `x is (I32 > 0)` / `x as (I32 > 0)` must be parenthesized (a tightening of SYN-6; it makes `x is T && y` parse without extra parentheses).
5. Lambda return-type annotations (`(x : I32) : I32 => ...`) are not parsed; return types are inferred.
6. A path followed by `{` is a struct literal only when the braces look like one (`{}`, `{ a : .. }`, `{ a, .. }`, `{ a }`).
7. Modules are merged across source sets: `common/x.tuff` and `<platform>/x.tuff` with the same path form one module (platform parts supply `actual` declarations). The spec's PLT-1 "present in both is N0002" contradicts PLT-2 and is not implemented.
8. USize/ISize are 64 bits; 32-bit targets are not supported by the checker.
9. Top-level `let` bindings are C globals. Module-init code tracks mutable globals like locals (flow facts), but function bodies see only their declared type; a call that may write globals resets what init code knew.
10. A top-level `let` may shadow an earlier one; functions see the final binding.
11. A variable shift `x << n` is modelled by a case split over `n` (bounded by the type width), so it is provable when the operand ranges are small enough.
12. Facts at join points are the disjunction of each live branch's new facts plus equalities for locals assigned in either branch (the spec is silent).
13. Closures capture by copy/move only; assigning to a captured variable is an error.
14. `.length` of a runtime-length array behind a pointer is not available at run time (only constant-length arrays, slices and strings).
15. Module inputs (`in let`): one module instance per distinct set of inputs, and an instance is shared only when all inputs are compile-time constants that compare equal (or equal types). The spec's runtime `Eq` comparison of arbitrary values is not implemented; a non-constant input always creates a new instance. An `in` borrow must have origin `global`; module-level bindings count as `global`.
16. Top-level `let` bindings that no function, type, or trait mentions are locals of the entry's init code (so moves and borrows apply to them); the others are C globals.
17. Shape inference of value generics (`[L : USize](n : 4 * L)`) is solved arithmetically (`mk(12)` infers L = 3) instead of unifying syntactically as FN-6 says; an argument that does not divide evenly gives T0004. Array lengths (`[T; L]`) are matched the same way.
18. Value generics that are used as run-time values must be compile-time constants (T0004 otherwise); non-constant ones may be used in types only.
19. A constant scrutinee of `match` is treated as an unknown value of its type, so `match (true) { case true => 1; }` is non-exhaustive (T0002), as in the spec's acceptance table.
20. A union-typed local holds nothing that must be consumed on a path where the facts rule out its linear members (so `if (p != 0) { ...; free(p); }` accepts, matching LIN-5's reference pattern).
21. Loans record a field path; borrows of different fields of the same root do not conflict (the spec's BOR-2 does not say). Calls conflict per whole global (BOR-6), using the transitive set of globals a function reads or writes.
22. Spec §9's loop examples `while (i < 10) i = i + 2` and the OBL-2 reject example `if (b != 0) a / b` are not errors under the specified solver (the guards prove the obligations); the suite uses genuinely unprovable variants instead.
23. Compile-time evaluation depth is limited to 3000 calls and 1,000,000 steps (R0008); type-expression nesting to 300 and expression nesting to 1500, to keep recursive definitions from overflowing the stack.
24. Types in function bodies produce no diagnostics for floats: float comparisons give no facts, float refinements are not reasoned about, and `F64 as I32` always fails with R0007.
25. `Type`-returning functions exist only at compile time (no body is emitted).
26. `alloc[T](n)` is a compiler intrinsic (not in the spec): zero-initialized program-lifetime storage returned as `*global mut [T]` whose length is `n`. It lets the self-hosted compiler build containers in safe Tuff.
27. `*global mut` pointers are Copy (they point into never-freed storage), so containers can be passed around without moving.
28. A `*Str` can be viewed as `*[U8]` with `as` (same representation).
29. An assignment through a pointer (`*(p + i) = x`) no longer counts as modifying the pointer variable when computing which locals a loop changes.
30. In generic calls, unsuffixed literals take the type the earlier arguments already determined for the parameter (`set(&mut v, 3, 33)` with `Vec[U32]` makes both literals U32).
31. Passing a `*mut` place as an argument reborrows it instead of moving it (spec FN-4), so a function can call several helpers with the same `*mut` parameter.
32. Self-hosting stage 1 (lexer): `selfhost/common/lexer.tuff` matches the Rust lexer token-for-token and diagnostic-for-diagnostic on 6,867 inputs (every fixture, example and selfhost source, plus 20 mutated variants of each). One deliberate limit: integer literals of 2^56 or more are lexed as "too large" and are not range-checked against 64-bit suffixes; the Rust reference dump uses the same cutoff.
33. Self-hosting stage 2 (parser): `selfhost/common/parser.tuff` builds the syntax tree as an arena of index-addressed nodes (Tuff has no recursive types by value) and matches the Rust parser's AST (every node and span) and parse diagnostics on 6,972 inputs (all fixtures plus 20 mutations each).
34. A block-bodied `if`/`while`/`else`/arm ends the statement: `while (c) { ... } *p = x;` is two statements (previously `*` was parsed as a multiplication of the block).
35. Compiler improvements found by the solver port: division and remainder by a variable divisor give bounds (|a / b| <= |a|, 0 <= a % b < b for b > 0), and products of two bounded values get a McCormick envelope, so `a * b` is provable when both factors have known bounds.
36. Self-hosting stage 3 (solver): `selfhost/common/solver.tuff` returns the same verdict as the Rust solver on 3,000 random problems (including the 308 that run out of fuel). Coefficients are bounded to 2^40 and elimination gives up past 2^20, instead of the Rust version's i128 limits.
