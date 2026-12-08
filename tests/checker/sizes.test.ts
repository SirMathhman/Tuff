import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("pointer-sized integers", () => {
  test("declares, suffixes and computes in USize and ISize", () => {
    const sources = [
      "let x : USize = 6; x",
      "6USize",
      "let x : ISize = -6; -x",
      "fn f(a : USize <= 5) : USize => a + 1; f(5)",
      "let x = 6ISize; if (x is ISize) 6 else 0",
      "let x = 6USize; if (x is Int) 6 else 0",
    ];
    for (const source of sources) {
      expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
    }
  });

  test("keeps them distinct from the 64-bit widths and in range", () => {
    expect(executeTuff("let x = 6USize; if (x is U64) 1 else 0")).toEqual({ ok: true, value: 0 });
    const rejected = [
      "1USize + 1U64",
      "let x = 1ISize; let y : I64 = x; y",
      "let x : USize = -1; x",
      "max<USize>() + 1USize",
      "min<ISize>() - 1ISize",
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });
});
