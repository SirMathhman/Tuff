import { describe, expect, test } from "bun:test";
import { executeTuff } from "./index.ts";

describe("executeTuff", () => {
  test("evaluates a literal integer", () => {
    expect(executeTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("evaluates negative integers and trims whitespace", () => {
    expect(executeTuff(" -42 ")).toEqual({ ok: true, value: -42 });
  });

  test("evaluates addition", () => {
    expect(executeTuff("1 + 2")).toEqual({ ok: true, value: 3 });
  });

  test("applies standard operator precedence", () => {
    expect(executeTuff("1 + 2 * 3")).toEqual({ ok: true, value: 7 });
    expect(executeTuff("2 * 3 + 4 - 6 / 3")).toEqual({ ok: true, value: 8 });
  });

  test("supports subtraction, multiplication, division, and modulo", () => {
    expect(executeTuff("10 - 4")).toEqual({ ok: true, value: 6 });
    expect(executeTuff("3 * 4")).toEqual({ ok: true, value: 12 });
    expect(executeTuff("7 / 2")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("7 % 3")).toEqual({ ok: true, value: 1 });
  });

  test("returns an error diagnostic for invalid source", () => {
    const result = executeTuff("@");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Unexpected character");
    }
  });

  test("returns an error diagnostic for division by zero", () => {
    expect(executeTuff("1 / 0")).toEqual({ ok: false, error: { message: "Division by zero" } });
  });

  test("returns an error diagnostic for incomplete expressions", () => {
    expect(executeTuff("1 +").ok).toBe(false);
    expect(executeTuff("").ok).toBe(false);
  });

  test("returns a diagnostic instead of crashing on deeply nested input", () => {
    const deep = "-".repeat(500) + "1";
    expect(executeTuff(deep).ok).toBe(false);
    const nested = "1+".repeat(500) + "1";
    expect(executeTuff(nested).ok).toBe(false);
    const mixed = "1+(-".repeat(300) + "1";
    expect(executeTuff(mixed).ok).toBe(false);
  });

  test("accepts nesting just under the depth limit", () => {
    // 150 minuses is even, so the result is positive; 250 exceeds the 200-level budget.
    expect(executeTuff("-".repeat(150) + "1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("-".repeat(250) + "1").ok).toBe(false);
  });

  test("evaluates parenthesized expressions", () => {
    expect(executeTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
  });

  test("evaluates braced expressions", () => {
    expect(executeTuff("{ 2 + 3 } * 4")).toEqual({ ok: true, value: 20 });
  });

  test("evaluates variable declarations in braced blocks", () => {
    expect(executeTuff("{ let x = 2 + 3; x } * 4")).toEqual({ ok: true, value: 20 });
  });

  test("evaluates top-level variable declarations", () => {
    expect(executeTuff("let y = { let x = 2 + 3; x } * 4; y")).toEqual({ ok: true, value: 20 });
  });

  test("supports mutable variables with assignment", () => {
    expect(executeTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
  });

  test("supports references with dereferencing", () => {
    expect(executeTuff("let x = 1; let y = &x; *y")).toEqual({ ok: true, value: 1 });
  });

  test("supports mutable references that can modify through dereference assignment", () => {
    expect(executeTuff("let mut x = 0; let y = &mut x; *y = 1; x")).toEqual({ ok: true, value: 1 });
  });

  test("enforces binding mutability on assignment", () => {
    const result = executeTuff("let x = 1; x = 2");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Cannot assign to immutable variable");
    }
  });

  test("prevents creating mutable reference to immutable variable", () => {
    const result = executeTuff("let x = 1; let y = &mut x");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain(
        "Cannot create mutable reference to immutable variable",
      );
    }
  });

  test("prevents writing through mutable reference to immutable variable", () => {
    // This should fail at reference creation time, not at write time
    const result = executeTuff("let x = 1; let y = &mut x; *y = 5");
    expect(result.ok).toBe(false);
  });

  test("evaluates boolean literals as numeric values", () => {
    expect(executeTuff("true")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("false")).toEqual({ ok: true, value: 0 });
  });

  test("supports boolean variables", () => {
    expect(executeTuff("let x = true; x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = false; x")).toEqual({ ok: true, value: 0 });
  });

  test("supports comparison operators", () => {
    expect(executeTuff("1 == 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 == 2")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 != 2")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 != 1")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 < 2")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("2 < 1")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 <= 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("2 <= 1")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("2 > 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 > 2")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 >= 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 >= 2")).toEqual({ ok: true, value: 0 });
  });

  test("prevents comparing booleans with numbers", () => {
    const result = executeTuff("true == 1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Cannot compare");
    }
  });

  test("supports if-else expressions", () => {
    expect(executeTuff("let x = if (true) 2 else 3; x")).toEqual({ ok: true, value: 2 });
    expect(executeTuff("let x = if (false) 2 else 3; x")).toEqual({ ok: true, value: 3 });
  });

  test("supports blocks as statements that can modify outer variables", () => {
    expect(executeTuff("let mut x = 0; { x = 1; } x")).toEqual({ ok: true, value: 1 });
  });

  test("supports if-else with blocks modifying outer variables", () => {
    expect(executeTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; } x")).toEqual({
      ok: true,
      value: 1,
    });
  });
});
