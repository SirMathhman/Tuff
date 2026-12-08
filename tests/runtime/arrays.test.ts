import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, TIMES, plusFor } from "../prelude.ts";

describe("fixed-size arrays end to end", () => {
  test("runs the motivating example", () => {
    expect(
      executeTuff(
        PLUS + "let array : [I32; 3] = [1, 2, 3]; plus(plus(array[0], array[1]), array[2])",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("infers element type and length without an annotation", () => {
    expect(executeTuff(TIMES + "let xs = [1, 2, 3]; times(xs[2], 10)")).toEqual({
      ok: true,
      value: 30,
    });
    // Unsuffixed literals adopt the one suffixed demand across the elements.
    expect(executeTuff(plusFor("U8") + "let xs = [1, 2U8, 3]; plusU8(xs[0], xs[1])")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("rejects elements that demand conflicting widths", () => {
    const failed = executeTuff("let xs = [1U8, 2U16]; xs[0]");
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.detail).toBe("type.widthConflict");
  });

  test("writes indexed elements only through a 'mut' variable", () => {
    const source =
      PLUS +
      "let mut xs = [1, 2, 3]; xs[0] = plus(xs[0], 10); xs[2] = 5; plus(plus(xs[0], xs[1]), xs[2])";
    expect(executeTuff(source)).toEqual({ ok: true, value: 18 });
    const immutable = executeTuff("let xs = [1, 2, 3]; xs[0] = 9");
    expect(immutable.ok).toBe(false);
    if (!immutable.ok) {
      expect(immutable.error.message).toContain(
        "Cannot assign to an element of immutable variable 'xs'",
      );
    }
    const compound = executeTuff(PLUS + "let xs = [1, 2, 3]; xs[0] = plus(xs[0], 1)");
    expect(compound.ok).toBe(false);
    if (!compound.ok) {
      expect(compound.error.message).toContain(
        "Cannot assign to an element of immutable variable 'xs'",
      );
    }
  });

  test("sums elements with a while loop over live storage", () => {
    const source =
      PLUS +
      plusFor("USize") +
      "let mut xs = [1, 2, 3]; let mut i : USize = 0; let mut s = 0; while (i < 3) { s = plus(s, xs[i]); i = plusUSize(i, 1) } s";
    expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
  });

  test("bounds-checks literal indices statically and rejects unproven computed ones", () => {
    const staticFail = executeTuff("let xs = [1, 2, 3]; xs[3]");
    expect(staticFail.ok).toBe(false);
    if (!staticFail.ok) {
      expect(staticFail.error.detail).toBe("type.indexOutOfBounds");
      expect(staticFail.error.message).toContain("out of range for [I32; 3]");
    }
    const computed = executeTuff("let xs = [1, 2, 3]; let i : USize = 3; xs[i]");
    expect(computed.ok).toBe(false);
    if (!computed.ok) {
      expect(computed.error.detail).toBe("type.indexOutOfBounds");
      expect(computed.error.message).toContain("Index is not proven inside the array or slice");
    }
  });
});

describe("fixed-size arrays bounds and types", () => {
  test("adopts the annotated width for unsuffixed literals and rejects length mismatches", () => {
    expect(executeTuff(plusFor("U8") + "let xs : [U8; 2] = [1, 2]; plusU8(xs[1], 5U8)")).toEqual({
      ok: true,
      value: 7,
    });
    const mismatch = executeTuff("let xs : [I32; 4] = [1, 2, 3]; xs[0]");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.detail).toBe("type.arrayLengthMismatch");
  });

  test("copies arrays when they are read, so writes never reach the original", () => {
    const source = "let a = [1, 2, 3]; let mut b = a; b[0] = 99; a[0]";
    expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
    expect(executeTuff(`${source}; b[0]`)).toEqual({ ok: true, value: 99 });
  });

  test("rejects arrays on unsupported surfaces with type.arrayUnsupported", () => {
    for (const source of [
      // An array-returning function is lawful; its result still cannot end a
      // program, whose result is an exit code.
      "fn f() => { let xs = [1, 2]; xs }; f()",
      "let xs = [1, 2]; xs",
    ]) {
      const failed = executeTuff(source);
      expect(failed.ok).toBe(false);
      if (!failed.ok) expect(failed.error.detail).toBe("type.arrayUnsupported");
    }
  });

  test("rejects indexing non-arrays and comparing whole arrays", () => {
    const indexed = executeTuff("let x = 5; x[0]");
    expect(indexed.ok).toBe(false);
    if (!indexed.ok)
      expect(indexed.error.message).toContain("Only arrays and slices can be indexed");
    const compared = executeTuff("let xs = [1, 2]; let ys = [3, 4]; xs == ys");
    expect(compared.ok).toBe(false);
    if (!compared.ok) {
      expect(compared.error.detail).toBe("type.arrayUnsupported");
      expect(compared.error.message).toContain("Cannot compare [I32; 2]");
    }
  });
});

describe("arrays crossing the call boundary", () => {
  test("passes an array to a parameter and reads its elements", () => {
    expect(executeTuff("fn f(a : [I32; 2]) : I32 => a[1]; f([7, 8])")).toEqual({
      ok: true,
      value: 8,
    });
  });

  test("passes a copy, so the callee never reaches the caller's storage", () => {
    const head = "fn f(a : [I32; 2]) : I32 => { let mut c = a; c[0] = 99; c[0] }; let xs = [1, 2]";
    // The body writes its own mutable copy and returns it.
    expect(executeTuff(`${head}; f(xs)`)).toEqual({ ok: true, value: 99 });
    // The caller's array is untouched by the call.
    expect(executeTuff(`${head}; f(xs); xs[0]`)).toEqual({ ok: true, value: 1 });
  });

  test("rejects writing through an array parameter and checks argument shapes", () => {
    const write = executeTuff("fn f(a : [I32; 2]) : I32 => { a[0] = 1; a[0] }");
    expect(write.ok).toBe(false);
    if (!write.ok)
      expect(write.error.message).toContain(
        "Cannot assign to an element of immutable variable 'a'",
      );
    const length = executeTuff("fn f(a : [I32; 2]) : I32 => a[0]; f([1, 2, 3])");
    expect(length.ok).toBe(false);
    if (!length.ok) expect(length.error.detail).toBe("type.arrayLengthMismatch");
    const width = executeTuff("fn f(a : [I32; 2]) : I32 => a[0]; f([1U8, 2U8])");
    expect(width.ok).toBe(false);
    if (!width.ok) expect(width.error.detail).toBe("type.widthConflict");
    // A call argument is not a demand site: the unannotated literal keeps its
    // default width, so the conflict surfaces as a mismatch.
    const inference = executeTuff("fn f(a : [U8; 2]) : U8 => a[0]; let xs = [1, 2]; f(xs)");
    expect(inference.ok).toBe(false);
    if (!inference.ok) expect(inference.error.detail).toBe("type.mismatch");
  });

  test("returns arrays from functions, annotated and inferred", () => {
    expect(executeTuff("fn f() : [I32; 2] => [5, 6]; f()[1]")).toEqual({ ok: true, value: 6 });
    expect(executeTuff("fn f() => { let xs = [1, 2]; xs }; f()[0]")).toEqual({
      ok: true,
      value: 1,
    });
    // A result crosses into another call like any value.
    expect(
      executeTuff("fn g(a : [I32; 2]) : I32 => a[1]; fn f() : [I32; 2] => [5, 6]; g(f())"),
    ).toEqual({ ok: true, value: 6 });
  });

  test("passes arrays through generic functions and function values", () => {
    expect(executeTuff("fn f<T>(a : [T; 2]) : T => a[1]; f<I32>([5, 6])")).toEqual({
      ok: true,
      value: 6,
    });
    expect(executeTuff("fn f() : [I32; 2] => [5, 6]; let g : () => [I32; 2] = f; g()[0]")).toEqual({
      ok: true,
      value: 5,
    });
    expect(
      executeTuff(
        "fn apply(g : ([I32; 2]) => I32, xs : [I32; 2]) : I32 => g(xs); fn id(a : [I32; 2]) : I32 => a[0]; apply(id, [3, 4])",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("passes arrays of string handles", () => {
    expect(
      executeTuff('fn f(names : [*Str; 2]) : USize => names.length; f(["ab", "cde"])'),
    ).toEqual({ ok: true, value: 2 });
  });

  test("keeps the copy boundary sound: a parameter's slice cannot escape, parameters stay immutable", () => {
    // A slice of the parameter borrows the callee's own copy, so returning
    // it would dangle; the escape gate rejects it.
    const escape = executeTuff("fn f(a : [I32; 2]) : *[I32] => &a; let xs = [7, 8]; f(xs)[0]");
    expect(escape.ok).toBe(false);
    if (!escape.ok) expect(escape.error.detail).toBe("type.referenceEscape");
    // Parameters stay immutable like every other parameter: no mutable borrow.
    const mutBorrow = executeTuff(
      "fn f(a : [I32; 2]) : I32 => { let mut r = &mut a; r[0] }; f([7, 8])",
    );
    expect(mutBorrow.ok).toBe(false);
    if (!mutBorrow.ok)
      expect(mutBorrow.error.message).toContain(
        "Cannot create mutable reference to immutable variable 'a'",
      );
    // Within the body, the parameter's slice reads the callee's copy.
    expect(
      executeTuff(
        "fn f(a : [I32; 2]) : I32 => { let s : *[I32] = &a; let i = 0USize; if (i < s.length) { s[i] } else { 0 } }; f([7, 8])",
      ),
    ).toEqual({ ok: true, value: 7 });
  });
});

describe("array literals and 'is' folds", () => {
  test("folds 'is' tests written against an array annotation", () => {
    const head = "let xs : [I32; 3] = [1, 2, 3]";
    expect(executeTuff(`${head}; xs is [I32; 3]`)).toEqual({ ok: true, value: 1 });
    expect(executeTuff(`${head}; xs is [I32; 4]`)).toEqual({ ok: true, value: 0 });
    expect(executeTuff(`${head}; xs is [Bool; 3]`)).toEqual({ ok: true, value: 0 });
  });

  test("rejects empty array literals at parse time", () => {
    const failed = executeTuff("let xs = []; xs");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe("syntax");
      expect(failed.error.message).toContain("Expected an element inside '['");
    }
  });
});
