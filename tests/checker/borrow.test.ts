import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS } from "../prelude.ts";

/**
 * Runs a program that must be rejected.
 * @param source - The program.
 * @returns The diagnostic message.
 */
function rejection(source: string): string {
  const result = executeTuff(source);
  return result.ok ? "" : result.error.message;
}

describe("borrow checking", () => {
  test("rejects a reference that outlives its target", () => {
    expect(rejection("let r = { let y = 3; &y }; *r")).toContain("does not live long enough");
  });

  test("moves '&mut' references", () => {
    const source = "let mut x = 1; let a = &mut x; let b = a; *a = 1;";
    expect(rejection(source)).toContain("Use of moved reference");
  });

  test("tracks borrows around loops", () => {
    const source = PLUS + "let mut x = 0; let r = &x; while (x < 3) { x = plus(x, *r); }";
    expect(rejection(source)).toContain("Borrow conflict");
  });

  test("keeps a reference produced by a match live", () => {
    const source = "let mut x = 1; let r = match (1) { case 1 => &x; case _ => &x; }; x = 6; *r";
    expect(rejection(source)).toContain("Borrow conflict");
  });

  test("rejects two mutable references through a match", () => {
    const source =
      "let mut x = 1; let r = match (1) { case 1 => &mut x; case _ => &mut x; }; let s = &mut x; *s = 9; *r";
    expect(rejection(source)).toContain("Borrow conflict");
  });

  test("accepts a match result used before its target changes", () => {
    expect(
      executeTuff("let mut x = 1; let r = match (1) { case 1 => &x; case _ => &x; }; *r"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("checks many live references quickly", () => {
    const names = Array.from({ length: 3000 }, (_, i) => `r${i}`);
    const source =
      "let a = 1; " +
      names.map((r) => `let ${r} = &a; `).join("") +
      names.map((r) => `*${r}; `).join("") +
      "a";
    expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
  }, 2000);

  test("limits reference type nesting", () => {
    expect(rejection("let r = 0; " + "let r = &r; ".repeat(201) + "1")).toContain("too deeply");
  });

  test("compares references by target", () => {
    expect(executeTuff("let x = 1; &x == &x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = 1; let y = 1; &x == &y")).toEqual({ ok: true, value: 0 });
  });

  test("tracks a mutable slice around a loop", () => {
    const source =
      PLUS +
      "let mut a: [I32; 3] = [1, 2, 3]; let s: *mut [I32] = &mut a; while (a[0] < 3) { s[0] = plus(s[0], 1); } s[0]";
    expect(rejection(source)).toContain("Borrow conflict");
  });

  test("accepts a slice-only loop over a mutable slice", () => {
    const source =
      PLUS +
      "let mut a: [I32; 3] = [1, 2, 3]; let s: *mut [I32] = &mut a; while (s[0] < 3) { s[0] = plus(s[0], 1); } s[0]";
    expect(executeTuff(source)).toEqual({ ok: true, value: 3 });
  });

  test("rejects a slice that outlives its array", () => {
    expect(rejection("let s = { let a: [I32; 3] = [1, 2, 3]; &a }; s[0]")).toContain(
      "does not live long enough",
    );
  });

  test("moves mutable slices", () => {
    const source =
      "let mut a: [I32; 3] = [1, 2, 3]; let s: *mut [I32] = &mut a; let t = s; s[0] = 1;";
    expect(rejection(source)).toContain("Use of moved reference");
  });

  test("rejects two mutable slices of one array", () => {
    const source =
      "let mut a: [I32; 3] = [1, 2, 3]; let s: *mut [I32] = &mut a; let t: *mut [I32] = &mut a; s[0] = 1; t[0]";
    expect(rejection(source)).toContain("Borrow conflict");
  });

  test("accepts two immutable slices of one array", () => {
    const source =
      PLUS +
      "let a: [I32; 3] = [1, 2, 3]; let s: *[I32] = &a; let t: *[I32] = &a; plus(s[0], t[0])";
    expect(executeTuff(source)).toEqual({ ok: true, value: 2 });
  });

  test("keeps a mutable slice produced by a match live", () => {
    const source =
      "let mut a: [I32; 2] = [1, 2]; let s = match (1) { case 1 => &mut a; case _ => &mut a; }; a[0] = 6; s[0]";
    expect(rejection(source)).toContain("Borrow conflict");
  });

  test("accepts an immutable slice produced by a match", () => {
    const source =
      "let a: [I32; 2] = [1, 2]; let s = match (1) { case 1 => &a; case _ => &a; }; s[0]";
    expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
  });
});
