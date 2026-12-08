import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS } from "../prelude.ts";

describe("evaluator", () => {
  test("evaluates arithmetic expressions", () => {
    expect(executeTuff("1 + 2 * 3")).toEqual({ ok: true, value: 7 });
    expect(executeTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
    expect(executeTuff("7 / 2")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("7 % 3")).toEqual({ ok: true, value: 1 });
  });

  test("returns a diagnostic for division by zero", () => {
    expect(executeTuff("1 / 0")).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Division by zero") },
    });
  });

  test("enforces depth limits instead of crashing", () => {
    expect(executeTuff("-".repeat(500) + "1").ok).toBe(false);
    expect(executeTuff("-".repeat(150) + "1")).toEqual({ ok: true, value: 1 });
  });

  test("evaluates variable declarations and assignments", () => {
    expect(executeTuff("let y = 20; y")).toEqual({ ok: true, value: 20 });
    expect(executeTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = 1; x = 2").ok).toBe(false);
  });

  test("evaluates compound assignment", () => {
    expect(executeTuff(PLUS + "let mut x = 1; x = plus(x, 2); x")).toEqual({ ok: true, value: 3 });
    expect(executeTuff(PLUS + "let x = 1; x = plus(x, 2)").ok).toBe(false);
  });

  test("evaluates references and dereferences", () => {
    expect(executeTuff("let x = 1; let y = &x; *y")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let mut x = 0; let y = &mut x; *y = 1; x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = 1; let y = &mut x").ok).toBe(false);
  });

  test("evaluates booleans and comparisons", () => {
    expect(executeTuff("true")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 < 2")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("(1 < 2) + 1").ok).toBe(false);
    expect(executeTuff("true == 1").ok).toBe(false);
  });

  test("evaluates if constructs", () => {
    expect(executeTuff("if (true) 1 else 2")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = if (false) 2 else 3; x")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("let x = if (true) 5; x").ok).toBe(false);
  });

  test("evaluates blocks with lexical scoping", () => {
    expect(executeTuff("{ let x = 2 + 3; x }")).toEqual({ ok: true, value: 5 });
    expect(executeTuff("let mut x = 0; { x = 1; } x")).toEqual({ ok: true, value: 1 });
  });

  test("evaluates while loops", () => {
    expect(executeTuff(PLUS + "let mut x = 0; while (x < 4) { x = plus(x, 1); } x")).toEqual({
      ok: true,
      value: 4,
    });
    expect(executeTuff(PLUS + "let mut x = 0; while (false) { x = plus(x, 1); } x")).toEqual({
      ok: true,
      value: 0,
    });
    expect(executeTuff(PLUS + "let mut x = 0; while (x) { x = plus(x, 1); }").ok).toBe(false);
  });

  test("evaluates break statements", () => {
    expect(
      executeTuff(PLUS + "let mut x = 0; while (x < 10) { x = plus(x, 1); if (x == 3) break; } x"),
    ).toEqual({
      ok: true,
      value: 3,
    });
    expect(executeTuff("while (true) { while (true) { break; } break; } 5")).toEqual({
      ok: true,
      value: 5,
    });
  });

  test("scopes break to loops inside its own function body", () => {
    expect(
      executeTuff(
        PLUS +
          "fn f(x : I32) => { let mut i = 0; while (true) { i = plus(i, 1); if (i >= x) break; } i }; f(7)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("rejects break outside a loop", () => {
    expect(executeTuff("break;").ok).toBe(false);
    expect(executeTuff("fn f() => break;").ok).toBe(false);
  });

  test("bounds runaway while loops with an iteration cap", () => {
    const result = executeTuff("while (true) {}", { maxIterations: 1000 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("maximum iteration count");
    }
  });
});

describe("break in value positions", () => {
  test("rejects break in a match arm", () => {
    expect(
      executeTuff("while (true) { match (1) { case 1 => { break }; case _ => 1; }; break; }").ok,
    ).toBe(false);
  });

  test("rejects break in block-valued positions", () => {
    expect(
      executeTuff(
        "while (true) { match (1) { case 1 => { break }; case _ => { break }; }; break; }",
      ).ok,
    ).toBe(false);
    expect(executeTuff("let x = { 1; break };").ok).toBe(false);
  });
});

describe("continue statements", () => {
  test("evaluates continue statements", () => {
    expect(
      executeTuff(
        PLUS +
          "let mut i = 0; let mut n = 0; while (i < 5) { i = plus(i, 1); if (i == 2) continue; n = plus(n, i); } n",
      ),
    ).toEqual({ ok: true, value: 13 });
  });

  test("scopes continue to the innermost loop", () => {
    expect(
      executeTuff(
        PLUS +
          "let mut s = 0; let mut i = 0; while (i < 3) { i = plus(i, 1); let mut j = 0; while (j < 3) { j = plus(j, 1); if (j == 1) continue; s = plus(s, 1); } } s",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("scopes continue to loops inside its own function body", () => {
    expect(
      executeTuff(
        PLUS +
          "fn f(x : I32) => { let mut i = 0; let mut n = 0; while (true) { i = plus(i, 1); if (i >= x) break; if (i == 2) continue; n = plus(n, i); } n }; f(5)",
      ),
    ).toEqual({ ok: true, value: 8 });
  });

  test("rejects continue outside a loop", () => {
    expect(executeTuff("continue;").ok).toBe(false);
    expect(executeTuff("fn f() => continue;").ok).toBe(false);
  });

  test("rejects continue in a value position", () => {
    expect(
      executeTuff("while (true) { match (1) { case 1 => { continue }; case _ => 1; }; break; }").ok,
    ).toBe(false);
  });

  test("bounds a loop of only continue statements with the iteration cap", () => {
    const result = executeTuff("while (true) { continue; }", { maxIterations: 100 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("maximum iteration count");
    }
  });
});
