import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

/**
 * Asserts each program is rejected for a condition it does not prove.
 * @param sources - The programs.
 */
function expectUnmet(sources: string[]): void {
  for (const source of sources) {
    expect(executeTuff(source)).toMatchObject({ ok: false, error: { detail: "type.refinement" } });
  }
}

describe("types with conditions", () => {
  test("accepts a value that meets the condition", () => {
    expect(executeTuff("let x : I32 != 0 = 1; x")).toEqual({ ok: true, value: 1 });
    expectUnmet(["let x : I32 != 0 = 0; x"]);
  });

  test("proves arithmetic and division from conditions and guards", () => {
    const sources = [
      "fn inc(a : I32 <= 100) => a + 1; inc(5)",
      "fn div(a : I32, b : I32 > 0) => a / b; div(12, 2)",
      "fn one() : I32 == 1 => 1; 5 + one()",
      "fn f(n : I32) => if (n < 100) n + 1 else 0; f(5)",
      "fn f(n : I32) : I32 != 0 => if (n != 0) n else 6; f(0)",
      "let mut x : I32 >= 0 = 1; x = 6; x",
      "let x : U8 <= max<U8>() = 6U8; x",
    ];
    for (const source of sources) {
      expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
    }
  });
});

describe("conditions inside other types", () => {
  test("keeps conditions on fields, elements, references and function types", () => {
    const sources = [
      "struct P { x : I32 > 0 } let p = P { x : 2 }; 12 / p.x",
      "let a : [I32 != 0; 2] = [1, 2]; 12 / a[1]",
      "let t : (I32 != 0, I32) = (2, 0); 12 / t.0",
      "let x : I32 != 0 = 2; let r : *I32 != 0 = &x; 12 / *r",
      "let mut x : I32 != 0 = 1; let r : *mut I32 != 0 = &mut x; *r = 6; x",
      "let mut a : [I32 > 0; 2] = [1, 2]; let s : *mut [I32 > 0] = &mut a; let u0 : USize = 0; if (u0 < s.length) { s[u0] = 6; } a[0]",
      "fn half(a : I32 > 0) => 12 / a; let h : (I32 > 0) => I32 = half; h(2)",
      "fn two() : I32 > 0 => 2; let h = two; 12 / h()",
      "fn read(r : *I32) => *r; let x : I32 != 0 = 6; read(&x)",
      "let a : [I32 != 0; 1] = [6]; let s : *[I32] = &a; let u0 : USize = 0; if (u0 < s.length) s[u0] else 0",
      "let a = [6]; let v : I32 != 0 = 6; let w : I32 = a[0]; w",
    ];
    for (const source of sources) {
      expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
    }
  });

  test("rejects unproven values entering nested conditions", () => {
    expectUnmet([
      "struct P { x : I32 > 0 } let p = P { x : 0 }; 0",
      "let a : [I32 != 0; 2] = [1, 0]; 0",
      "let t : (I32 != 0, I32) = (0, 0); 0",
      "struct P { mut x : I32 > 0 } let mut p = P { x : 1 }; p.x = 0; 0",
      "let mut a : [I32 != 0; 1] = [1]; a[0] %= 1; 0",
      "fn g(a : I32 > 0) => a; let h : (I32 > 0) => I32 = g; h(0)",
      "struct P { x : Bool != 0 } 0",
      "let a = [5]; let v : I32 != 0 = a[0]; 0",
    ]);
    const mismatched = [
      "let mut x : I32 != 0 = 1; let r : *mut I32 = &mut x; 0",
      "let mut x = 1; let r : *mut I32 != 0 = &mut x; 0",
      "let mut a : [I32 != 0; 1] = [1]; let s : *mut [I32] = &mut a; 0",
      "fn g(a : I32 > 0) => a; let h : (I32) => I32 = g; 0",
    ];
    for (const source of mismatched) {
      expect(executeTuff(source)).toMatchObject({ ok: false, error: { detail: "type.mismatch" } });
    }
  });

  test("keeps a place's condition off arithmetic results", () => {
    const sources = [
      "let mut m : I32 > 0 = 1; 10 / (m / 10)",
      "let mut m : I32 > 0 = 1; 10 % (m % m)",
      "fn one() : I32 > 0 => 1; 10 / (one() / 10)",
      "struct P { x : I32 > 0 } let p = P { x : 1 }; 10 / (p.x / 10)",
      "let a : [I32 > 0; 1] = [1]; 10 / (a[0] / 10)",
      "let t : (I32 > 0, I32) = (1, 0); 10 / (t.0 / 10)",
      "let x : I32 > 0 = 1; let r : *I32 > 0 = &x; 10 / (*r / 10)",
    ];
    for (const source of sources) {
      expect(executeTuff(source)).toMatchObject({
        ok: false,
        error: { detail: "type.divisionByZero" },
      });
    }
    const array = "let m : I32 > 0 = 1; let mut a = [m]; a[0] = 0; a[0]";
    expect(executeTuff(array)).toEqual({ ok: true, value: 0 });
  });

  test("proves literals assigned to conditioned arrays and tuples", () => {
    const array = "let mut a : [I32 > 0; 1] = [1]; a = [2]; a[0]";
    const tuple = "let mut t : (I32 > 0, I32) = (1, 1); t = (2, 2); t.0";
    for (const source of [array, tuple]) {
      expect(executeTuff(source)).toEqual({ ok: true, value: 2 });
    }
    expectUnmet(["let mut a : [I32 > 0; 1] = [1]; a = [0]; 0"]);
    const unrelated = "let a : I32 > 0 = 1; let mut k = 0; a + { k = 1; -1 }";
    expect(executeTuff(unrelated)).toEqual({ ok: true, value: 0 });
  });
});

describe("conditions across branches and bounds", () => {
  test("lets branches and arms forget conditions they disagree on", () => {
    const arrays = "let a : [I32 > 0; 1] = [6]; let b : [I32 != 0; 1] = [2]; let c = [3]; ";
    const sources = [
      arrays + "let r = if (true) a else c; r[0]",
      arrays + "let r = if (true) a else b; r[0]",
      arrays + "let r = match (1) { case 1 => a; case _ => c; }; r[0]",
      arrays + "let r = if (true) &a else &c; let u0 : USize = 0; if (u0 < r.length) r[u0] else 0",
    ];
    for (const source of sources) {
      expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
    }
    const refs = "let mut x : I32 != 0 = 1; let mut y = 1; let r = if (true) &mut x else &mut y; 0";
    expect(executeTuff(refs)).toMatchObject({ ok: false });
  });

  test("rejects a condition no value can meet", () => {
    expectUnmet([
      "fn f(a : I32 > max<I32>()) => a; 0",
      "fn f() : U8 < 0 => 0U8; 0",
      "let x : U8 == 300 = 1U8; 0",
    ]);
  });

  test("proves a compound divisor after its value is checked", () => {
    const z =
      "fn z(r : *mut U8) : U8 == 1 => { *r = 0U8; 1U8 }; let mut n = 5U8; let mut x = 10U8;";
    for (const op of ["/=", "%="]) {
      const source = `${z} if (n > 0) { x ${op} z(&mut n) * n; x } else 0U8`;
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
    const valid = "let n = 5U8; let mut x = 10U8; x /= (if (n > 0) n else 1); x";
    expect(executeTuff(valid)).toEqual({ ok: true, value: 2 });
  });

  test("rejects values and writes that are not proven", () => {
    expectUnmet([
      "fn inc(a : I32 <= 100) => a; inc(101)",
      "fn f(n : I32) : I32 != 0 => n; 0",
      "let mut x : I32 >= 0 = 1; x = -1; x",
      "let mut x : I32 < 10 = 1; x += 1; x",
      "let mut x : I32 != 0 = 1; let r = &mut x; *r = 0; 0",
      "let x : Bool != 0 = true; 0",
      "fn g(a : I32 > 0) => a; let h = g; h(0)",
    ]);
  });
});

describe("joined conditions with '&'", () => {
  test("holds every condition a value must meet", () => {
    expect(executeTuff("let x : I32 > 0 & I32 < 4 = 2; x")).toEqual({ ok: true, value: 2 });
    expect(executeTuff("fn inc(a : I32 >= 0 & I32 <= 100) => a + 1; inc(5)")).toEqual({
      ok: true,
      value: 6,
    });
    const rejected = [
      "let x : I32 > 0 & I32 < 4 = 4; x",
      "let x : I32 > 0 & I32 < 1 = 1; x",
      "let mut x : I32 > 0 & I32 < 4 = 1; x = 5; x",
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({
        ok: false,
        error: { detail: "type.refinement" },
      });
    }
  });

  test("joins conditions inside nested types and rejects different types", () => {
    expect(executeTuff("let t : (I32 > 0, I32) & (I32 < 4, I32) = (2, 0); t.0")).toEqual({
      ok: true,
      value: 2,
    });
    expect(executeTuff("let x : I32 & U8 = 1; x")).toMatchObject({
      ok: false,
      error: { detail: "type.refinement" },
    });
  });

  test("joins conditions on array elements", () => {
    expect(executeTuff("let a : [I32 > 0 & I32 < 4; 2] = [1, 3]; a[1]")).toEqual({
      ok: true,
      value: 3,
    });
    expect(executeTuff("let a : [I32 > 0 & I32 < 4; 2] = [1, 4]; a[1]")).toMatchObject({
      ok: false,
      error: { detail: "type.refinement" },
    });
    expect(executeTuff("let a : [I32 > 0 & U8; 2] = [1, 3]; a[1]")).toMatchObject({
      ok: false,
      error: { detail: "type.refinement" },
    });
  });

  test("groups joined conditions in parentheses, including under a pointer", () => {
    expect(executeTuff("let t : (I32 > 0 & I32 < 4) = 2; t")).toEqual({ ok: true, value: 2 });
    expect(
      executeTuff(
        "let mut x : I32 < 4 & I32 > 0 = 2; fn idr(r : *(I32 > 0 & I32 < 4)) : I32 => *r; idr(&x)",
      ),
    ).toEqual({ ok: true, value: 2 });
    expect(executeTuff("fn f(r : *(I32, U8)) : I32 => 1; 0")).toMatchObject({
      ok: false,
      error: { code: "syntax" },
    });
  });

  test("compares joined conditions in any order", () => {
    expect(
      executeTuff(
        "fn id(x : I32 < 4 & I32 > 0) : I32 => x; let f : (I32 > 0 & I32 < 4) => I32 = id; f(2)",
      ),
    ).toEqual({ ok: true, value: 2 });
  });
});
