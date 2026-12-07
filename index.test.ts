import { describe, expect, test } from "bun:test";
import { executeTuff } from "./index.ts";

describe("executeTuff", () => {
  test("evaluates a literal integer", () => {
    expect(executeTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("evaluates negative integers and trims whitespace", () => {
    expect(executeTuff(" -42 ")).toEqual({ ok: true, value: -42 });
  });

  test("returns an error diagnostic for invalid source", () => {
    const result = executeTuff("abc");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("abc");
    }
  });
});