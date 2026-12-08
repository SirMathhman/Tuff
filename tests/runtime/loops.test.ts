import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, plusFor } from "../prelude.ts";

describe("for loops over arrays", () => {
  test("iterates every element in order", () => {
    // The loop variable takes each element in turn.
    expect(
      executeTuff("let xs = [10, 20, 30]; let mut last = 0; for (x in xs) { last = x } last"),
    ).toEqual({ ok: true, value: 30 });
    expect(
      executeTuff(PLUS + "let xs = [1, 2, 3]; let mut s = 0; for (x in xs) { s = plus(s, x) } s"),
    ).toEqual({
      ok: true,
      value: 6,
    });
  });

  test("break exits the loop early and continue skips an element", () => {
    const head = PLUS + "let xs = [1, 2, 3]; let mut s = 0";
    expect(
      executeTuff(`${head}; for (x in xs) { if (x == 2) { break } s = plus(s, x) } s`),
    ).toEqual({
      ok: true,
      value: 1,
    });
    expect(
      executeTuff(`${head}; for (x in xs) { if (x == 2) { continue } s = plus(s, x) } s`),
    ).toEqual({
      ok: true,
      value: 4,
    });
  });

  test("nests, and shadows an enclosing name without leaking it out", () => {
    // Each outer element runs the inner loop once, so the sum is 1*2 + 2*2.
    expect(
      executeTuff(
        PLUS + "let mut s = 0; for (x in [1, 2]) { for (y in [3, 4]) { s = plus(s, x) } } s",
      ),
    ).toEqual({ ok: true, value: 6 });
    // The loop variable shadows the outer name only within the body.
    expect(executeTuff("let x = 5; let mut s = 0; for (x in [1, 2]) { s = s } x")).toEqual({
      ok: true,
      value: 5,
    });
  });

  test("runs inside a function body and produces no value of its own", () => {
    expect(
      executeTuff(
        PLUS +
          "fn total(xs : [I32; 3]) : I32 => { let mut s = 0; for (x in xs) { s = plus(s, x) } s }; total([1, 2, 3])",
      ),
    ).toEqual({ ok: true, value: 6 });
    // A block ending in a for has no tail value, so the program exits 0.
    expect(executeTuff("let xs = [1, 2]; for (x in xs) { }")).toEqual({ ok: true, value: 0 });
  });

  test("iterates string-handle elements and the builtin args", () => {
    expect(
      executeTuff(
        plusFor("USize") +
          'let names = ["ab", "cde"]; let mut n : USize = 0; for (s in names) { n = plusUSize(n, s.length) } n',
      ),
    ).toEqual({ ok: true, value: 5 });
    expect(executeTuff("let mut n = 0; for (a in args) { n = n } n")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("rejects a non-array target and a write to the loop variable", () => {
    const target = executeTuff("let y = 5; for (x in y) { }");
    expect(target.ok).toBe(false);
    if (!target.ok)
      expect(target.error.message).toContain("Only arrays and slices can be iterated");
    const variable = executeTuff("let xs = [1, 2]; for (x in xs) { x = 5 }");
    expect(variable.ok).toBe(false);
    if (!variable.ok)
      expect(variable.error.message).toContain("Cannot assign to immutable variable 'x'");
  });

  test("reads each element from the target's live storage, not a snapshot", () => {
    const head =
      "fn plus(a : I32, b : I32) : I32 => { let mut r : I32 = 0; if (b >= 0) { if (a <= max<I32>() - b) { r = a + b } }; r }; let mut xs = [1, 2]";
    // The second iteration reads the element the first iteration overwrote.
    expect(
      executeTuff(`${head}; let mut s = 0; for (x in xs) { s = plus(s, x); xs[1] = 10 }; s`),
    ).toEqual({ ok: true, value: 11 });
    // The write is visible after the loop too.
    expect(executeTuff(`${head}; for (x in xs) { xs[0] = 9 }; xs[0]`)).toEqual({
      ok: true,
      value: 9,
    });
  });

  test("transfers target the innermost loop across kinds", () => {
    const head =
      "fn plus(a : I32, b : I32) : I32 => { let mut r : I32 = 0; if (b >= 0) { if (a <= max<I32>() - b) { r = a + b } }; r }; ";
    // A break in the inner for ends it, and the while keeps iterating.
    expect(
      executeTuff(
        head +
          "let mut s = 0; let mut i = 0; while (i < 3) { for (x in [10, 20]) { if (x > 15) { break }; s = plus(s, x) }; i = i + 1 }; s",
      ),
    ).toEqual({ ok: true, value: 30 });
    // A continue in the inner while skips its iteration, not the for's.
    expect(
      executeTuff(
        head +
          "let mut s = 0; for (x in [1, 2]) { let mut i = 0USize; while (i < 3USize) { i = i + 1USize; if (i == 1USize) { continue }; s = plus(s, x) } }; s",
      ),
    ).toEqual({ ok: true, value: 6 });
  });
});

describe("for loops over slices", () => {
  test("iterates a borrowed slice", () => {
    expect(
      executeTuff(
        PLUS +
          "let xs = [1, 2, 3]; let sl = &xs; let mut s = 0; for (x in sl) { s = plus(s, x) } s",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("iterates a mutable slice", () => {
    expect(
      executeTuff(
        PLUS +
          "let mut xs = [1, 2, 3]; let sl = &mut xs; let mut s = 0; for (x in sl) { s = plus(s, x) } s",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("rejects using a reference to the loop variable after the loop", () => {
    // The body stores a borrow of the loop variable through a mutable
    // pointer; using it once the loop's frame is gone is a borrow error.
    const failed = executeTuff(
      "fn store(xs : *[I32], out : *mut *I32) : I32 => { for (x in xs) { *out = &x }; 0 }; let ys = [7, 8]; let y = 5; let mut q = &y; store(&ys, &mut q); *q",
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("Borrow conflict");
  });
});
