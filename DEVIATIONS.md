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
