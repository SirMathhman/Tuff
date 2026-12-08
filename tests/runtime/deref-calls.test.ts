import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("dereferencing a call's returned reference", () => {
  test("reads the referenced value", () => {
    expect(executeTuff("fn ident(p : *I32) : *I32 => p; let x = 1; *ident(&x)")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("writes through the returned reference to its target", () => {
    expect(
      executeTuff("fn ident(p : *mut I32) : *mut I32 => p; let mut x = 1; *ident(&mut x) = 7; x"),
    ).toEqual({ ok: true, value: 7 });
  });
});
