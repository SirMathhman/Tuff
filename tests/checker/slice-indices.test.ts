import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS } from "../prelude.ts";

describe("slice guards and index increments", () => {
  test("a guard on a slice's length does not survive a live reference that reassigns it", () => {
    const source =
      "let a = [1, 2, 3]; let b = [9]; let mut s : *[I32] = &a; let i : USize = 2; let r = &mut s; if (i < s.length) { *r = &b; s[i] } else 0";
    expect(executeTuff(source)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Borrow conflict") },
    });
  });

  test("a slice loop guarded by its length indexes and increments the index", () => {
    const source =
      PLUS +
      "let a = [1, 2, 3]; let s : *[I32] = &a; let mut i : USize = 0; let mut t = 0; while (i < s.length) { t = plus(t, s[i]); i += 1 } t";
    expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
  });

  test("an unguarded USize increment is not proven inside its width", () => {
    expect(executeTuff("let mut i : USize = 0; i += 1; i")).toMatchObject({
      ok: false,
      error: { detail: "type.overflow" },
    });
  });
});
