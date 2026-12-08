import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, TIMES, MINUS, timesFor } from "../prelude.ts";

describe("functions end to end", () => {
  test("runs the motivating example", () => {
    expect(
      executeTuff(
        PLUS + "fn add(first : I32, second : I32) : I32 => plus(first, second); add(3, 4)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("resolves calls to functions declared later", () => {
    const source =
      TIMES +
      "fn outer(x : I32) : I32 => inner(x); fn inner(y : I32) : I32 => times(y, 2); outer(3)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 6 });
  });

  test("accepts a braced block body", () => {
    expect(
      executeTuff(
        PLUS + TIMES + "fn f(x : I32) : I32 => { let y = plus(x, 1); times(y, 2) }; f(5)",
      ),
    ).toEqual({
      ok: true,
      value: 12,
    });
  });

  test("allows recursion with a base case", () => {
    const fact =
      MINUS +
      TIMES +
      "fn fact(n : I32) : I32 => if (n <= 1) { 1I32 } else { times(n, fact(minus(n, 1))) }";
    expect(executeTuff(`${fact}; fact(5)`)).toEqual({ ok: true, value: 120 });
  });

  test("caps runaway recursion with a diagnostic", () => {
    const boom = PLUS + "fn boom(n : I32) : I32 => boom(plus(n, 1)); boom(0)";
    const capped = executeTuff(boom, { maxCallDepth: 16 });
    expect(capped.ok).toBe(false);
    if (!capped.ok) {
      expect(capped.error.code).toBe("runtime");
      expect(capped.error.message).toContain("Call depth exceeded (16)");
    }
    expect(executeTuff(boom).ok).toBe(false);
  });

  test("writes through a mutable reference parameter", () => {
    const source =
      PLUS +
      "let mut x = 10;\nfn bump(p : *mut I32) : I32 => { *p = plus(*p, 1); *p };\nbump(&mut x)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 11 });
  });

  test("returns a caller-derived reference and writes back through it", () => {
    const setup = "let mut v = 7; fn id(p : *mut I32) : *mut I32 => p; let r = id(&mut v)";
    expect(executeTuff(`${setup}; *r`)).toEqual({ ok: true, value: 7 });
    expect(executeTuff(PLUS + `${setup}; { *r = plus(*r, 1); *r }`)).toEqual({
      ok: true,
      value: 8,
    });
  });
});

describe("function references and call rules", () => {
  test("rejects returning a reference created inside the function", () => {
    const local = executeTuff("fn bad() : *I32 => { let z = 1; &z }");
    expect(local.ok).toBe(false);
    if (!local.ok) expect(local.error.detail).toBe("type.referenceEscape");
    const merged = executeTuff(
      "fn f(c : Bool) : *I32 => if (c) { let z = 1; &z } else { let y = 2; &y }",
    );
    expect(merged.ok).toBe(false);
    if (!merged.ok) expect(merged.error.detail).toBe("type.referenceEscape");
  });

  test("reads through a shared reference parameter", () => {
    const source = "let x = 9; fn read(p : *I32) : I32 => *p; read(&x)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 9 });
  });

  test("keeps function bodies isolated from surrounding variables", () => {
    const leak = executeTuff("let v = 7; fn leaky() : I32 => v; leaky()");
    expect(leak.ok).toBe(false);
    if (!leak.ok) expect(leak.error.message).toContain("Undefined variable 'v'");
  });

  test("reports unknown callees and arity mismatches", () => {
    const unknown = executeTuff("nope(1)");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.detail).toBe("type.undefinedFunction");
    const arity = executeTuff("fn f(a : I32) : I32 => a; f(1, 2)");
    expect(arity.ok).toBe(false);
    if (!arity.ok) expect(arity.error.detail).toBe("type.arityMismatch");
    const duplicate = executeTuff("fn f() : I32 => 1; fn f() : I32 => 2");
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.message).toContain("declared twice");
  });

  test("adopts argument widths like let initializers", () => {
    const half = "fn halve(x : U8) : U8 => x / 2";
    expect(executeTuff(`${half}; halve(10)`)).toEqual({ ok: true, value: 5 });
    const conflict = executeTuff(`${half}; halve(300U16)`);
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.detail).toBe("type.widthConflict");
  });

  test("declares functions inside blocks", () => {
    expect(executeTuff("{ fn inner() : I32 => 5; inner() }")).toEqual({ ok: true, value: 5 });
  });

  test("checks call chains deeper than expression nesting", () => {
    let chain = "";
    for (let i = 300; i >= 1; i--)
      chain += `fn f${i}(x : I32) : I32 => ${i === 1 ? "x" : `f${i - 1}(x)`}; `;
    const result = executeTuff(`${chain} f300(1)`);
    expect(result.ok).toBe(true);
  });

  test("rejects laundering a body-local reference through a parameter", () => {
    const source = "fn b(q : *I32) : *I32 => q; fn a(s : I32) : *I32 => b(&s); let z = a(1); *z";
    expect(executeTuff(source).ok).toBe(false);
  });

  test("rejects laundering when the dangling read happens in an intermediate frame", () => {
    const source =
      "fn b(q : *I32) : *I32 => q; fn a(s : I32) : *I32 => b(&s); fn c() : I32 => { let r = a(1); *r }; c()";
    expect(executeTuff(source).ok).toBe(false);
  });
});

describe("inferred return types", () => {
  test("infers the return type when the annotation is omitted", () => {
    expect(
      executeTuff(PLUS + "fn add(first : I32, second : I32) => plus(first, second); add(3, 4)"),
    ).toEqual({
      ok: true,
      value: 7,
    });
  });

  test("infers through a chain of inferred functions", () => {
    const source = "fn one(x : I32) => x; fn two(x : I32) => one(x); two(4)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 4 });
  });

  test("infers a recursive function from its base case", () => {
    const source =
      MINUS +
      TIMES +
      "fn fact(n : I32) => if (n <= 1) { 1I32 } else { times(n, fact(minus(n, 1))) }; fact(5)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 120 });
  });

  test("requires an annotation when no path pins the return type", () => {
    const source = "fn spin(x : I32) => spin(x); spin(1)";
    const result = executeTuff(source);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toBe("type.returnTypeUnknown");
  });

  test("keeps annotated regions intact when an inferred body calls them", () => {
    const flag = executeTuff("fn flag() : Bool => 1 is Int; fn user() => flag(); user()");
    expect(flag).toEqual({ ok: true, value: 1 });
    const sum = executeTuff(
      PLUS +
        "fn double(x : I32) : I32 => plus(x, x); fn sum(n : I32) => { let mut t = 0; while (t < n) { t = plus(double(t), 1) }; t }; sum(3)",
    );
    expect(sum).toEqual({ ok: true, value: 3 });
  });

  test("rejects laundering through an inferred intermediate frame", () => {
    const source = "fn b(q : *I32) => q; fn a(s : I32) => b(&s); let z = a(1); *z";
    expect(executeTuff(source).ok).toBe(false);
  });

  test("pins a recursive function from an anchor on any branch, in any order", () => {
    const source =
      PLUS +
      "fn pick(n : I32) => if (n == 0) { later(n) } else { 7 }; fn later(n : I32) => n; plus(pick(0), pick(2))";
    expect(executeTuff(source)).toEqual({ ok: true, value: 7 });
  });

  test("reports unpinnable types without leaking the placeholder", () => {
    const source =
      PLUS + "fn use(x : I32) => *spin(x); fn spin(y : I32) => spin(plus(y, 1)); use(1)";
    const result = executeTuff(source);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.detail).toBe("type.returnTypeUnknown");
      expect(result.error.message).not.toContain("inferred type");
    }
  });

  test("arithmetic adopts a narrow-width function return", () => {
    expect(executeTuff(PLUS + "fn f() : I32 => 4I32; plus(f(), 1)")).toEqual({
      ok: true,
      value: 5,
    });
    expect(executeTuff(timesFor("U8") + "fn g(x : U8) : U8 => x; timesU8(g(2), 3)")).toEqual({
      ok: true,
      value: 6,
    });
    const mismatch = executeTuff(PLUS + "fn h() : I32 => 4I32; fn k() : U8 => 1U8; plus(h(), k())");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.detail).toBe("type.widthConflict");
  });
});
