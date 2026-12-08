import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("float literals and defaults", () => {
  test("unsuffixed float literals take the default float", () => {
    expect(executeTuff("13.0")).toEqual({ ok: true, value: 13 });
    expect(executeTuff("1.5 + 1")).toEqual({ ok: true, value: 2.5 });
    expect(executeTuff("-13.0")).toEqual({ ok: true, value: -13 });
  });

  test("suffixed float literals take their width", () => {
    expect(executeTuff("13.0F32 + 1")).toEqual({ ok: true, value: 14 });
    expect(executeTuff("-13.0F32")).toEqual({ ok: true, value: -13 });
    expect(executeTuff("1.0 + 13.0F32")).toEqual({ ok: true, value: 14 });
  });

  test("integer-form literals adopt a float width", () => {
    expect(executeTuff("13.0F64 + 1")).toEqual({ ok: true, value: 14 });
    expect(executeTuff("let mut y : F32 = 1.5; y * 2.0")).toEqual({ ok: true, value: 3 });
  });
});

describe("float is-tests and comparisons", () => {
  test("folds is-tests against the float widths", () => {
    expect(executeTuff("1.0 is F64")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("13.0F32 is F32")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("13.0 is F32")).toEqual({ ok: true, value: 0 });
  });

  test("Int does not cover the floats", () => {
    expect(executeTuff("13.0 is Int")).toEqual({ ok: true, value: 0 });
  });

  test("compares two floats of one width", () => {
    expect(executeTuff("13.0 < 14.0")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("13.0 == 13.0F64")).toEqual({ ok: true, value: 1 });
  });

  test("rejects comparing across families", () => {
    const result = executeTuff("1.5 < 2");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Cannot compare F64 with I32");
  });
});

describe("float mixing rules", () => {
  test("rejects a float literal entering an integer width", () => {
    const op = executeTuff("13.0 + 1U8");
    expect(op.ok).toBe(false);
    if (op.ok) return;
    expect(op.error.detail).toBe("type.widthConflict");
    const init = executeTuff("let x : I32 = 1.5");
    expect(init.ok).toBe(false);
    if (init.ok) return;
    expect(init.error.detail).toBe("type.widthConflict");
  });

  test("rejects two suffixed float widths in one operation", () => {
    const result = executeTuff("13.0F32 + 1.0F64");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.detail).toBe("type.widthConflict");
  });

  test("rejects a suffixed float conflicting with its target", () => {
    const result = executeTuff("let x : F32 = 13.0F64");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.detail).toBe("type.widthConflict");
  });
});

describe("float divisor rule", () => {
  test("rejects a constant zero float divisor", () => {
    const result = executeTuff("13.0 / 0.0");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.detail).toBe("type.divisionByZero");
  });

  test("rejects an unproven float divisor", () => {
    const result = executeTuff("let x = 1.0; let y = 2.0; x / y");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.detail).toBe("type.divisionByZero");
  });
});

describe("floats in composite positions", () => {
  test("array literals of floats adopt the default float", () => {
    expect(executeTuff("let xs = [1.0, 2.5]; xs[0] + xs[1]")).toEqual({ ok: true, value: 3.5 });
  });

  test("struct fields hold floats", () => {
    const source = "struct P { mut x : F64 } let mut p = P { x : 1.5 }; p.x + 0.5";
    expect(executeTuff(source)).toEqual({ ok: true, value: 2 });
  });

  test("tuple elements hold floats", () => {
    expect(executeTuff("let t = (1.0, 2); t.0 + 0.5")).toEqual({ ok: true, value: 1.5 });
  });

  test("compound assignment combines floats", () => {
    expect(executeTuff("let mut x = 1.0; x += 0.5; x")).toEqual({ ok: true, value: 1.5 });
  });

  test("function parameters and results take float widths", () => {
    expect(executeTuff("fn f(x : F64) => x * 2.0; f(1.5)")).toEqual({ ok: true, value: 3 });
  });

  test("an annotated read demands a float width into an array literal", () => {
    expect(executeTuff("let xs = [1.0, 2.0]; let y : F32 = xs[0]; y * 2.0")).toEqual({
      ok: true,
      value: 2,
    });
  });
});

describe("float negative zero", () => {
  test("normalizes negative zero like the integer widths", () => {
    const result = executeTuff("let x = -1.0; x * 0.0");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.is(result.value, -0)).toBe(false);
  });
});

describe("float division", () => {
  test("keeps the quotient's fraction", () => {
    expect(executeTuff("13.0 / 2.0")).toEqual({ ok: true, value: 6.5 });
    expect(executeTuff("let x = 7.5; x / 2.0")).toEqual({ ok: true, value: 3.75 });
  });

  test("divides through a function body and a compound assignment", () => {
    expect(executeTuff("fn half(x : F64) => x / 2.0; half(7.5)")).toEqual({
      ok: true,
      value: 3.75,
    });
    expect(executeTuff("let mut x = 7.0; x /= 2.0; x")).toEqual({ ok: true, value: 3.5 });
  });

  test("truncates integer division exactly as before", () => {
    expect(executeTuff("7 / 2")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("-7 / 2")).toEqual({ ok: true, value: -3 });
  });

  test("takes the float remainder", () => {
    expect(executeTuff("7.5 % 2.0")).toEqual({ ok: true, value: 1.5 });
  });
});

describe("float compound assignment on non-variable places", () => {
  test("divides a float struct field by a proven-nonzero variable", () => {
    const source =
      "struct P { mut x : F64 } let mut p = P { x : 8.0 }; " +
      "let mut b = 2.0; if (b != 0) { p.x /= b; } p.x";
    expect(executeTuff(source)).toEqual({ ok: true, value: 4 });
  });

  test("divides a float array element by a proven-nonzero variable", () => {
    const source =
      "let mut xs = [8.0, 4.0]; let mut b = 2.0; " + "if (b != 0) { xs[0] /= b; } xs[0]";
    expect(executeTuff(source)).toEqual({ ok: true, value: 4 });
  });

  test("adds to a float struct field under a guard", () => {
    const source =
      "struct P { mut x : F64 } let mut p = P { x : 2.0 }; " +
      "let mut b = 3.0; if (b != 0) { p.x += b; } p.x";
    expect(executeTuff(source)).toEqual({ ok: true, value: 5 });
  });
});

test("two strategies agree on a NaN result instead of reporting a mismatch", () => {
  // Repeated squaring overflows F64 to Infinity (2^2048); Infinity - Infinity
  // is NaN under both strategies, which the parity check must read as agreement.
  const squarings = Array.from({ length: 11 }, () => "x = x * x;").join(" ");
  const result = executeTuff(`let mut x = 2.0; ${squarings} x - x`);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(Number.isNaN(result.value)).toBe(true);
});
