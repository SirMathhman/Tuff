# Deviations from SPECIFICATION-v0.1.0-1.md

The implementation leads; every deviation or gap-fill is logged here and will be
folded into SPECIFICATION-v0.1.0-2.md.

1. `tuff-hir` is folded into `tuff-check` (name resolution is a module there), to keep the crate graph small.
2. Block-bodied functions (`fn f() : T => { ... }`) and match arms with block bodies may omit the trailing `;` (spec grammar requires it). The scheduler example relies on this.
3. `if`/`while`/`match`-arm bodies may be an assignment (`while (i < 3) i = i + 1;`), which the spec's own §9 examples use even though SYN-8 says assignment is a statement. The parser wraps it in a block.
4. The operand of `as` and `is` is a unary-level expression, so refinement types in `x is (I32 > 0)` / `x as (I32 > 0)` must be parenthesized (a tightening of SYN-6; it makes `x is T && y` parse without extra parentheses).
5. Lambda return-type annotations (`(x : I32) : I32 => ...`) are not parsed; return types are inferred.
6. A path followed by `{` is a struct literal only when the braces look like one (`{}`, `{ a : .. }`, `{ a, .. }`, `{ a }`).
