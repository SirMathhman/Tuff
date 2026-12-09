import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("proving divisors nonzero", () => {
  test("proves a folded divisor nonzero, guarded or not", () => {
    expect(executeTuff("let x : I32 = 1; let y = 1 / x; y")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x : I32 = 1; let y = if (x != 0) 1 / x else 0; y")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("accepts a folded or guarded divisor, rejects one no proof reaches", () => {
    const rejected = [
      "let mut x = 1; if (x != 0) { x = 0; 4 / x } else 0",
      "struct P { x : I32 } let p = P { x : 1 }; if (p.x != 0) 4 / p.x else 0",
      "let a = [1]; if (a[0] != 0) 4 / a[0] else 0",
      "let x = 1; if (x != 0) { fn f(x : I32) : I32 => 4 / x; f(x) }",
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("by zero is not ruled out") },
      });
    }
    // A divisor folded through immutable lets is proven nonzero; the guard
    // shapes that were once the only proof now ride alongside the fold.
    const folded: [string, number][] = [
      ["let x = 1; let mut y = 4; y /= x; y", 4],
      ["let x = 1; let mut y = 4; y %= x; y", 0],
      ["let x = 1; if (0 != x) 4 / x else 0", 4],
      ["let x = 1; if (x != 0) 0 else 4 / x", 0],
      ["let x = 1; if (x != 0) { let x = 2; 4 / x } else 0", 2],
    ];
    for (const [source, value] of folded) {
      expect(executeTuff(source)).toEqual({ ok: true, value });
    }
    const guarded = "let x = 2; let mut y = 9; if (x != 0) { y /= x; y %= x; }; y";
    expect(executeTuff(guarded)).toEqual({ ok: true, value: 0 });
    const adopted = "let x : I32 = 1; if (x != 0) 0 else x";
    expect(executeTuff(adopted)).toEqual({ ok: true, value: 0 });
  });

  test("passes an expected width through blocks, if chains and match arms", () => {
    const bodies = [
      "if (x != 0) { 1 / x } else { 0 }",
      "if (x != 0) { 1 / x } else 0",
      "if (x != 0) 1 / x else if (x != 0) 2 else 0",
      "if (x != 0) { match (x) { case 1 => 1 / x; case _ => 0; } } else 0",
      "if (x != 0) match (x) { case 1 => 1 / x; case _ => { 0 }; } else { 0 }",
    ];
    for (const body of bodies) {
      const source = `fn f(x : I32) : I32 => ${body}; f(1)`;
      expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
    }
  });

  test("requires arithmetic to be proven inside its width", () => {
    const head = "let x : I32 = 1; let y : I32 = 2; ";
    const proven: [string, number][] = [
      // Constant lets fold on their own: a fold that fits the width is proof.
      ["x + y", 3],
      ["if (x <= max<I32>() - y) x + y else 0", 3],
      ["if (x >= min<I32>() + y) x - y else 0", -1],
      ["if (x <= max<I32>() / y) x * y else 0", 2],
      ["if (x != min<I32>()) -x else 0", -1],
      [
        "fn add(a : I32, b : I32) : I32 => if (b >= 0) { if (a <= max<I32>() - b) a + b else 0 } else 0; add(x, y)",
        3,
      ],
      ["let mut i = 0; while (i < 3) { if (i <= max<I32>() - 1) { i += 1 } }; i", 3],
    ];
    for (const [body, value] of proven) {
      expect(executeTuff(head + body)).toEqual({ ok: true, value });
    }
    const stale = [
      "let mut i = 0; if (i <= max<I32>() - 1) { while (i != 3) { i += 1 } }; i",
      "let mut i = 0; if (i <= max<I32>() - 1) { i = max<I32>(); i + 1 } else 0",
      "let mut i = 0; if (i <= max<I32>() - 1) { let r = &mut i; *r = 5; i + 1 } else 0",
    ];
    for (const source of stale) {
      expect(executeTuff(source)).toMatchObject({ ok: false, error: { detail: "type.overflow" } });
    }
  });

  test("proves guards whose constant side folds through an immutable let", () => {
    // The same guard in two spellings: a folded constant proves like one
    // written in place, so the bound and the nonzero fact are established
    // either way.
    expect(
      executeTuff("let z = 100U8; let mut x = 50U8; if (x <= z) { x + x } else { 0U8 }"),
    ).toEqual({ ok: true, value: 100 });
    expect(
      executeTuff("let z = 0U8; let mut x = 5U8; if (x != z) { 10 / x } else { 0U8 }"),
    ).toEqual({ ok: true, value: 2 });
  });
});

describe("overflow proofs stay sound", () => {
  test("rejects constants that leave the safe-integer range", () => {
    const sources = ["2147483647 * 2147483647", "max<I64>() + 1I64", "max<I64>() + max<I64>()"];
    for (const source of sources) {
      expect(executeTuff(source)).toMatchObject({ ok: false, error: { detail: "type.overflow" } });
    }
  });

  test("drops a guard once its variable can change", () => {
    const guard = "let mut x = 1; if (x <= max<I32>() - 1) { ";
    const sources = [
      "let mut x = 1; if (x <= max<I32>() - 1) { while (x > 0) { x + 1; x = max<I32>(); } }",
      "fn set(r : *mut I32) => { *r = max<I32>(); }; " + guard + "set(&mut x); x + 1; }",
      guard + "x /= 1; x + 1; }",
      guard + "match (1) { case _ => { x = max<I32>(); 0 }; }; x + 1; }",
    ];
    for (const source of sources) {
      expect(executeTuff(source)).toMatchObject({ ok: false, error: { detail: "type.overflow" } });
    }
    // The left operand is read before the right one writes, so the guard covers it.
    expect(executeTuff(guard + "x + { x = max<I32>(); 1 }; }")).toEqual({ ok: true, value: 0 });
  });

  test("proves an element's index after the assigned value, as it runs", () => {
    const start = "let mut d : USize = 10; let mut a = [5, 5]; if (d != 0) { ";
    for (const op of ["=", "/="]) {
      const source = `${start}a[10 / d - 1] ${op} { d = 0; 1 }; }; 0`;
      expect(executeTuff(source)).toMatchObject({
        ok: false,
        error: { detail: "type.divisionByZero" },
      });
    }
    const argument =
      "fn at(i : I32 > 0) : USize => 0; let mut d = 1; let mut a = [5]; if (d > 0) { a[at(d)] = { d = 0; 1 }; }; 0";
    expect(executeTuff(argument)).toMatchObject({
      ok: false,
      error: { detail: "type.refinement" },
    });
    const unchecked = ["let mut a = [5]; a[true] = 1; 0", "let mut a = [5]; a[nope] += 1; 0"];
    for (const source of unchecked) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
    // The borrow graph follows the same order: the write through 'r' precedes the read of 'x'.
    const borrowed =
      "let mut x : USize < 2 = 0; let r = &mut x; let mut a = [5, 5]; a[x] = { *r = 1; 7 }; a[1]";
    expect(executeTuff(borrowed)).toEqual({ ok: true, value: 7 });
    const live = "let mut x : USize = 0; let mut a = [5]; let r = &mut x; a[x] = 1; *r = 0; 0";
    expect(executeTuff(live)).toMatchObject({ ok: false });
  });

  test("rules out the one signed quotient that overflows", () => {
    const rejected = [
      "fn f(a : I32) : I32 => a / -1; f(min<I32>())",
      "fn f(a : I8, b : I8) : I8 => if (b != 0) a / b else a; f(-128, -1)",
      "fn f(a : I32) => { let mut x = a; x /= -1; x }; f(1)",
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false, error: { detail: "type.overflow" } });
    }
    const accepted = [
      "fn f(a : I32) : I32 => if (a != min<I32>()) a / -1 else 0; f(-4)",
      "fn f(a : I32, b : I32) : I32 => if (b != 0) { if (b >= 0) a / b else 0 } else 0; f(8, 2)",
      "fn f(a : I32) : I32 => a / 2; f(8)",
    ];
    for (const source of accepted) {
      expect(executeTuff(source)).toEqual({ ok: true, value: 4 });
    }
  });
});
