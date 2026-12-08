import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("executeTuff narrow-width constants", () => {
  test("rejects constant arithmetic overflowing its width statically", () => {
    const result = executeTuff("255U8 + 1U8");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("does not fit U8");
    }
    // The fold reaches nested binaries and constant lets, dead branches alike.
    expect(executeTuff("1 + (255U8 + 1U8)").ok).toBe(false);
    expect(executeTuff("if (false) { let x = 255U8; x + 1U8 } else 1").ok).toBe(false);
    // A computed value keeps the generic runtime overflow rule.
    expect(executeTuff("let mut x = 255U8; x + 1U8")).toEqual({ ok: true, value: 256 });
  });

  test("range-checks constants adopted into narrow widths", () => {
    expect(executeTuff("let y: I8 = 255").ok).toBe(false);
    expect(executeTuff("let y: I8 = -200").ok).toBe(false);
    expect(executeTuff("let y: I8 = -128; y")).toEqual({ ok: true, value: -128 });
    expect(executeTuff("fn g(x : I8) => x; g(255)").ok).toBe(false);
    expect(executeTuff("fn f() : I8 => 255").ok).toBe(false);
    // A negated suffixed literal folds into its width, not against its raw magnitude.
    expect(executeTuff("-128I8 + 0I8")).toEqual({ ok: true, value: -128 });
    expect(executeTuff("0I8 - -128I8").ok).toBe(false);
    // An operation range-checks its folded result, not its pieces.
    expect(executeTuff("let y: I8 = 128 - 256; y")).toEqual({ ok: true, value: -128 });
  });
});
