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
});
