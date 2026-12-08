import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS } from "../prelude.ts";

describe("slices borrow array storage end to end", () => {
  test("runs the motivating example", () => {
    expect(
      executeTuff(
        PLUS +
          "let array = [1, 2, 3]; let slice: *[I32] = &array; let u0 : USize = 0; let u1 : USize = 1; let u2 : USize = 2; plus(plus(if (u0 < slice.length) slice[u0] else 0, if (u1 < slice.length) slice[u1] else 0), if (u2 < slice.length) slice[u2] else 0)",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("infers the element width a slice binding or index read demands", () => {
    expect(
      executeTuff(
        "let array = [1, 2, 3]; let slice: *[U8] = &array; let u0 : USize = 0; if (u0 < slice.length) slice[u0] else 0",
      ),
    ).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let array = [1, 2, 3]; let y: I32 = array[0]; y")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("writes through a mutable slice into the caller's array", () => {
    const source =
      PLUS +
      "let mut array = [1, 2, 3]; let slice: *mut [I32] = &mut array; let u0 : USize = 0; let u1 : USize = 1; let u2 : USize = 2; if (u0 < slice.length) { slice[u0] = 10; } plus(plus(if (u0 < slice.length) slice[u0] else 0, if (u1 < slice.length) slice[u1] else 0), if (u2 < slice.length) slice[u2] else 0)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 15 });
    expect(executeTuff(`${source}; array[0]`)).toEqual({ ok: true, value: 10 });
    const compound =
      PLUS +
      "let mut array = [1, 2, 3]; let slice: *mut [I32] = &mut array; let u0 : USize = 0; if (u0 < slice.length) { slice[u0] = plus(slice[u0], 10); } if (u0 < slice.length) slice[u0] else 0";
    expect(executeTuff(compound)).toEqual({ ok: true, value: 11 });
  });

  test("rejects writes through an immutable slice", () => {
    const failed = executeTuff(
      "let array: [I32; 3] = [1, 2, 3]; let slice: *[I32] = &array; slice[0] = 9",
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok)
      expect(failed.error.message).toContain("Cannot assign through an immutable slice");
  });

  test("compares slices by identity, not by elements", () => {
    const same = "let a = [1, 2, 3]; let s: *[I32] = &a; let t: *[I32] = &a; s == t";
    const different =
      "let a = [1, 2, 3]; let b = [4, 5, 6]; let s: *[I32] = &a; let t: *[I32] = &b; s == t";
    expect(executeTuff(same)).toEqual({ ok: true, value: 1 });
    expect(executeTuff(different)).toEqual({ ok: true, value: 0 });
  });

  test("folds 'is' tests written against slice annotations", () => {
    const head = "let array: [I32; 3] = [1, 2, 3]; let slice: *[I32] = &array";
    expect(executeTuff(`${head}; slice is *[I32]`)).toEqual({ ok: true, value: 1 });
    expect(executeTuff(`${head}; slice is *[U8]`)).toEqual({ ok: true, value: 0 });
  });

  test("shares storage with functions taking and returning slice parameters", () => {
    const head =
      PLUS +
      "fn head(s: *[I32]) => { let u0 : USize = 0; if (u0 < s.length) s[u0] else 0 }; let a: [I32; 2] = [1, 2]; plus(head(&a), a[1])";
    expect(executeTuff(head)).toEqual({ ok: true, value: 3 });
    const view =
      "fn view(s: *mut [I32]) => s; let mut b: [I32; 2] = [1, 2]; let v = view(&mut b); let u0 : USize = 0; if (u0 < v.length) { v[u0] = 42; } b[0]";
    expect(executeTuff(view)).toEqual({ ok: true, value: 42 });
  });

  test("rejects returning a slice into the function's own scope", () => {
    const failed = executeTuff("fn make() => { let xs = [1, 2, 3]; &xs }; make()");
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.detail).toBe("type.referenceEscape");
  });

  test("rejects slice indices no guard proves inside the slice", () => {
    const failed = executeTuff("let array = [1, 2, 3]; let slice: *[I32] = &array; slice[5]");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.detail).toBe("type.indexOutOfBounds");
      expect(failed.error.message).toContain("Index is not proven inside the array or slice");
    }
  });

  test("rejects literals that conflict with the demanded element width", () => {
    const failed = executeTuff("let array = [1, 2U8, 3]; let slice: *[I32] = &array; slice[0]");
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.detail).toBe("type.widthConflict");
  });

  test("infers only through demand sites the walk models", () => {
    // The demand arrives before the array exists, so nothing is inferred.
    const before = executeTuff("let slice: *[I32] = &array; let array = [1, 2, 3]");
    expect(before.ok).toBe(false);
    if (!before.ok) expect(before.error.message).toContain("Undefined variable 'array'");
    // A copy is no longer the literal the demand was collected against.
    const copied = executeTuff("let array = [1, 2, 3]; let copy = array; let y: I8 = copy[0]");
    expect(copied.ok).toBe(false);
    if (!copied.ok) {
      expect(copied.error.detail).toBe("type.widthConflict");
      expect(copied.error.message).toContain(
        "Initializer of 'y' demands I32, but the target holds I8",
      );
    }
  });
});

describe("slices reject unsupported surface shapes", () => {
  test("rejects a slice whose element is not a scalar or handle in a signature", () => {
    const failed = executeTuff("fn f(s: *mut [*I32]) => 0; 1");
    expect(failed.ok).toBe(false);
    if (!failed.ok)
      expect(failed.error.message).toContain(
        "cannot mention a slice whose element is not a scalar or '*Str'",
      );
  });

  test("rejects a mutable slice crossing into an immutable slice parameter", () => {
    const failed = executeTuff(
      "fn f(s: *[I32]) => { let u0 : USize = 0; if (u0 < s.length) s[u0] else 0 }; let mut a: [I32; 3] = [1, 2, 3]; f(&mut a)",
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("it must be *[I32]");
  });

  test("yields a reference to the slice, not a nested slice, on '&slice'", () => {
    const failed = executeTuff("let a: [I32; 2] = [1, 2]; let s = &a; let r = &s; r[0]");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.message).toContain("Only arrays and slices can be indexed");
      expect(failed.error.message).toContain("&*[I32]");
    }
  });

  test("rejects a slice as a struct field", () => {
    const failed = executeTuff("struct P { x : *mut [I32] } 1");
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("cannot declare field 'x'");
  });
});
