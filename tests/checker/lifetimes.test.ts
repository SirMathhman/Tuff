import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("lifetimes blocks end to end", () => {
  test("runs the motivating example", () => {
    expect(
      executeTuff("lifetimes t { fn ident(p : *t I32) : *t I32 => p; } let x = 1; *ident(&x)"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("accepts tags in let annotations and function types on mutable pointers", () => {
    expect(
      executeTuff(
        "lifetimes t { fn read(p : *mut t I32) : I32 => *p; let mut x = 7; let f : (*mut t I32) => I32 = read; let p : *mut t I32 = &mut x; *p = 9; f(p) }",
      ),
    ).toEqual({ ok: true, value: 9 });
  });

  test("rejects a tag naming a lifetime that no enclosing block declares", () => {
    const program = executeTuff("fn ident(p : *t I32) : *t I32 => p; 1");
    expect(program).toMatchObject({ ok: false, error: { detail: "syntax.undeclaredLifetime" } });
  });

  test("ends a lifetime's scope with its block", () => {
    const program = executeTuff("lifetimes t { let x = 1; } fn ident(p : *t I32) : *t I32 => p; 1");
    expect(program).toMatchObject({ ok: false, error: { detail: "syntax.undeclaredLifetime" } });
  });

  test("rejects a lifetime named like a type", () => {
    const program = executeTuff("lifetimes I32 { let x = 1; x }");
    expect(program).toMatchObject({ ok: false, error: { detail: "syntax.lifetimeNameClash" } });
  });

  test("rejects a result that borrows from an unrelated lifetime", () => {
    const program = executeTuff(
      "lifetimes a { lifetimes b { fn g(p : *a I32) : *b I32 => p; } } let x = 1; *g(&x)",
    );
    expect(program).toMatchObject({ ok: false, error: { detail: "type.lifetimeUnrelated" } });
  });

  test("accepts a result tagged with a lifetime one of its parameters carries", () => {
    expect(
      executeTuff("lifetimes a { fn g(p : *a I32) : *a I32 => p; } let x = 1; *g(&x)"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("keeps 'lifetimes' an ordinary name outside a block header", () => {
    expect(executeTuff("let lifetimes = 3; lifetimes")).toEqual({ ok: true, value: 3 });
  });
});
