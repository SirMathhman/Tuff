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
      "let mut x : I32 != 0 = 1; let r = &mut x; 0",
      "let x : Bool != 0 = true; 0",
      "fn g(a : I32 > 0) => a; let h = g; 0",
    ]);
  });
});
