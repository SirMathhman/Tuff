# Undefined Behavior

Tuff aims to fail statically: no stage throws, and every invariant violation becomes a diagnostic rather than a misbehavior. This register lists the behavior that is not yet fully pinned down — places where a result depends on an implementation detail, a soundness gap, or a missing enforcement. It is a living document: update it as the implementation moves. Each entry states what happens today and the path to pinning it down.

## Soundness gaps

- **Dynamic-call blindness**: Calls through function values stitch no flow-graph instruction, so aliasing is invisible to borrow analysis: two `&mut` references to one variable are rejected through a name and accepted through a variable. Until indirect calls reach the flow graph, such calls cannot return non-handle references.
- **Value-construct uniformity**: Every value construct must lower identically; a construct that skips the shared result-temporary path lets borrows escape undetected. Each construct needs a borrow test mirroring `if`, and unwinding transfers must reach every construct the same way.
- **Interprocedural origins**: The escape gate assumes reference parameters are caller-derived, so a body-local one laundered through a call slips past it; borrow dataflow currently catches the result. The fix is merging per-call-site origins.
- **Two definitions of meaning**: The runtime walks the AST while the checker analyzes the lowered flow graph, so a fact both decide is defined twice, and a divergence between the definitions is a soundness hole. Arithmetic and value copy are already shared: the evaluator and the generated code call the same helpers, and index bounds are proven statically, leaving no run-time definition to duplicate. `isPlaceNode` is one shared predicate across the checker, evaluator, and emitter, and storage stepping is a checker fact the emitter consumes, so no stage re-derives where a base steps. Known duplicates: the builtin `args` visibility and function values' name fallback and name-string representation.

## Under-enforced semantics

- **Proof coverage**: Arithmetic, divisors, and array indices are proven by constants folded through immutable lets, ranges, or fixed guard shapes, so compound `+`, `-`, `*` on fields, elements and dereferences can never be proven — they fold to nothing and no guard names them. `I64`, `U64`, `ISize` and `USize` are capped at the safe-integer range. Proofs also rely on borrow analysis to stop aliased writes, so dynamic-call blindness affects them. Value ranges follow checking order. Conditioned places reject compound writes except provable ones on variables, and a nested condition must match exactly or be forgotten, never implied.
- **Slice bounds**: A slice carries no length, so each slice index must be proven by a guard `i < s.length` on the same variable. No run-time bounds check remains: the checker proves every index before compilation, so generated code indexes directly.
- **Loan precision**: Loans merge as "may" facts, so some safe programs are rejected; relaxations need branch and loop tests before they land.
- **Width-inference coverage**: An unannotated array literal adopts a later numeric-width demand only where the pre-pass models it — an annotated slice binding or a direct annotated index read. A demand arriving through a call argument, or a copy that breaks the chain, leaves the default width, so the conflict surfaces as an ordinary mismatch elsewhere.
- **Inference anchoring**: Return-type absorption anchors from any path, so order cannot decide acceptance, and a placeholder adopting a demanded shape can still mismatch far from its declaration. Conflicts should be reported at their source.

## Host and resources

- No source-size limit applies before lexing, so a large program consumes the host's memory during parsing.
- No single fuel budget covers checking and execution, so nested loops can run forever; the language deliberately has no loop cap and no call-depth cap, so only a host limit can bound either.
- Deeply nested source or unbounded recursion exhausts the host's stack: the parser, checker and evaluator recurse over the source, and no nesting budget rejects deep input first. The public boundary reports the exhaustion as a `runtime.hostStackExhausted` diagnostic rather than throwing it at the host.
- No memory bound exists for analysis; the public boundary catch reports an internal fault as a diagnostic.
- Until the missing bounds exist, run untrusted programs in a separate process with time and memory limits.

## Implementation details, not promises

- **Slice storage**: A slice local holds the borrowed array's run-time cell, which the evaluator steps through via `isCell`, checking the brand every cell is created with rather than the object's shape. Emission no longer steps at run time: the checker records each slice base an index or length read acts on, and the emitter appends one `.value` statically. The builtin `args` is excluded, its storage being the bare argv array. The cell model is an internal detail, never an interop path with another host.
- **Character representation**: The runtime stores a char as its code point, which fits the U32 range; that representation is an implementation detail, never an interop path with `U32`.
- **String-handle storage**: A handle's storage is the literal's own, and `&s` on a handle refers to the handle, not to the string; this deliberately bends the reference model.
- **Mirrored corners**: The compiled path mirrors the interpreter's corner cases rather than fixing them: a value-position `break` rides out as a marker the enclosing declaration swallows. Fixing it is a language change that must land on both paths at once.
- **Float width**: F32 and F64 differ only to the static type system: the runtime holds both as the host's double, and F32 never rounds to single precision. The widths promise compatibility, `is` tests, and adoption — not runtime precision. An overflowing float result stays a legal value — Infinity, and the NaN an Infinity difference produces; the host decides what such an exit code means.
