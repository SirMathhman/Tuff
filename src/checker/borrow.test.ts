import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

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
    const source = "let mut x = 0; let r = &x; while (x < 3) { x += *r; }";
    expect(rejection(source)).toContain("Borrow conflict");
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
});
