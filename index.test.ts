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
    const result = executeTuff("abc");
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
  });
});
