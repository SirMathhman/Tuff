import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("character literals end to end", () => {
  test("runs the motivating example", () => {
    expect(executeTuff("let x : Char = 'a'; x")).toEqual({ ok: true, value: 97 });
  });

  test("evaluates escapes and non-ASCII code points", () => {
    expect(executeTuff("'\\n'")).toEqual({ ok: true, value: 10 });
    expect(executeTuff("'é'")).toEqual({ ok: true, value: 233 });
  });

  test("compares characters but rejects arithmetic on them", () => {
    expect(executeTuff("'a' == 'b'")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("'a' < 'b'")).toEqual({ ok: true, value: 1 });
    const arithmetic = executeTuff("'a' + 1");
    expect(arithmetic.ok).toBe(false);
    if (!arithmetic.ok) {
      expect(arithmetic.error.message).toContain("Left operand of '+' has type Char");
    }
  });

  test("keeps Char distinct from numeric types", () => {
    const mismatch = executeTuff("let x : Char = 300; x");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.detail).toBe("type.mismatch");
    const compare = executeTuff("'a' != 97");
    expect(compare.ok).toBe(false);
    if (!compare.ok) expect(compare.error.message).toContain("Cannot compare Char with number");
  });

  test("flows through annotations, mutation, and 'is' tests", () => {
    expect(executeTuff("let mut c : Char = 'a'; c = 'b'; c")).toEqual({ ok: true, value: 98 });
    expect(executeTuff("'a' is Char")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 is Char")).toEqual({ ok: true, value: 0 });
  });
});
