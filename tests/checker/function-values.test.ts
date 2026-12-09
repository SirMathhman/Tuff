import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, MINUS } from "../prelude.ts";

describe("first-class function values end to end", () => {
  test("runs the motivating example", () => {
    expect(
      executeTuff(
        PLUS +
          "fn add(first : I32, second : I32) : I32 => plus(first, second); let func : (I32, I32) => I32 = add; func(3, 4)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("infers the function type without an annotation", () => {
    expect(
      executeTuff(
        PLUS +
          "fn add(first : I32, second : I32) : I32 => plus(first, second); let func = add; func(3, 4)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("reassigns a function-typed variable to another function of the same type", () => {
    expect(
      executeTuff(
        PLUS +
          MINUS +
          "fn add(a : I32, b : I32) : I32 => plus(a, b); fn sub(a : I32, b : I32) : I32 => minus(a, b); let mut func = add; func = sub; func(5, 2)",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("supports a zero-parameter function type", () => {
    expect(executeTuff("fn answer() : I32 => 42; let f : () => I32 = answer; f()")).toEqual({
      ok: true,
      value: 42,
    });
  });

  test("nests function types in annotations and signatures", () => {
    expect(
      executeTuff(
        PLUS +
          "fn double(x : I32) : I32 => plus(x, x); fn curried(x : I32) : (I32) => I32 => double; fn applyNest(f : (I32) => (I32) => I32, n : I32) : I32 => { let g = f(n); g(n) }; applyNest(curried, 3)",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("passes a function value as an argument", () => {
    expect(
      executeTuff(
        PLUS +
          "fn apply(f : (I32, I32) => I32, a : I32, b : I32) : I32 => f(a, b); fn add(first : I32, second : I32) : I32 => plus(first, second); apply(add, 3, 4)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("returns a function value from a function", () => {
    expect(
      executeTuff(
        "fn ident(x : I32) : I32 => x; fn make() : (I32) => I32 => ident; let f = make(); f(9)",
      ),
    ).toEqual({ ok: true, value: 9 });
  });

  test("rejects a mismatched function type and a wrong-arity call", () => {
    const mismatch = executeTuff(
      PLUS +
        "fn add(first : I32, second : I32) : I32 => plus(first, second); let func : (I32) => I32 = add; func",
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok)
      expect(mismatch.error.message).toContain("Initializer of 'func' has type (I32, I32) => I32");
    const arity = executeTuff(
      PLUS +
        "fn add(first : I32, second : I32) : I32 => plus(first, second); let func = add; func(3)",
    );
    expect(arity.ok).toBe(false);
    if (!arity.ok)
      expect(arity.error.message).toContain("Call through 'func' expects 2 arguments, got 1");
  });

  test("rejects calling a non-function and ending a program with a function", () => {
    const call = executeTuff("let n = 5; n(3)");
    expect(call.ok).toBe(false);
    if (!call.ok) expect(call.error.message).toContain("Cannot call a value of type I32");
    const result = executeTuff("fn add(x : I32) : I32 => x; add");
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error.message).toContain("Expected a numeric value, got a function");
  });

  test("rejects 'is' on a function type, an empty group without '=>', and a function-typed field", () => {
    const isFn = executeTuff("fn add(x : I32) : I32 => x; let f = add; f is (Int) => Int");
    expect(isFn.ok).toBe(false);
    if (!isFn.ok) expect(isFn.error.message).toContain("'is' cannot test function types");
    const empty = executeTuff("fn add(x : I32) : I32 => x; let f : () = add; f");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.message).toContain("Expected '=>' after '()'");
    const field = executeTuff("struct P { f : (I32) => I32 }; P { f : 1 }");
    expect(field.ok).toBe(false);
    if (!field.ok) expect(field.error.message).toContain("cannot declare field 'f' with this type");
  });
});

describe("architectural review fixes for function values", () => {
  test("a shadowing variable wins in call position, like in reads", () => {
    const shadowed = executeTuff("fn add(a : I32) : I32 => a; let add = 5; add(1)");
    expect(shadowed.ok).toBe(false);
    if (!shadowed.ok) expect(shadowed.error.message).toContain("Cannot call a value of type I32");
    const throughValue = executeTuff(
      PLUS +
        "fn add(a : I32) : I32 => a; fn inc(a : I32) : I32 => plus(a, 1); let add = inc; add(1)",
    );
    expect(throughValue).toEqual({ ok: true, value: 2 });
  });

  test("rejects a dynamic call returning a reference until indirect calls reach the flow graph", () => {
    const program = executeTuff(
      "fn idr(r : *mut I32) : *mut I32 => r; fn make() : (*mut I32) => *mut I32 => idr; let mut x = 5; let f = make(); let r = f(&mut x); *r",
    );
    expect(program.ok).toBe(false);
    if (!program.ok) expect(program.error.message).toContain("cannot return a reference");
    const shared = executeTuff(
      "fn idr(r : *I32) : *I32 => r; fn make() : (*I32) => *I32 => idr; let mut x = 5; let f = make(); let r = f(&x); let p = &mut x; *p = 9; *r",
    );
    expect(shared.ok).toBe(false);
  });
});

describe("anonymous functions capture by value", () => {
  test("calls a lambda value stored in a variable", () => {
    expect(executeTuff("let f = (x : I32) => x; f(1)")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let f = () => 42; f()")).toEqual({ ok: true, value: 42 });
    expect(executeTuff("let f = (x : I32) : I32 => x; f(2)")).toEqual({ ok: true, value: 2 });
    expect(executeTuff("let f = () => { let a = 1; a }; f()")).toEqual({ ok: true, value: 1 });
  });

  test("captures surrounding names as copies taken at creation", () => {
    expect(executeTuff("let n = 5; let f = (x : I32) => x == n; f(5)")).toEqual({
      ok: true,
      value: 1,
    });
    // The copy is taken when the value is created: a later change is invisible.
    expect(executeTuff("let mut n = 0; let f = () => n; n = 5; f()")).toEqual({
      ok: true,
      value: 0,
    });
    expect(executeTuff("let mut arr = [1, 2]; let f = () => arr[0]; arr[0] = 9; f()")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("captures through nesting and named-function frames", () => {
    expect(
      executeTuff("let n = 1; let f = (x : I32) => (y : I32) => x == n; let g = f(1); g(1)"),
    ).toEqual({ ok: true, value: 1 });
    expect(executeTuff("fn g(x : I32) => { let f = (y : I32) => x == y; f(3) }; g(3)")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff(`let s = "hi"; let f = () => s.length; f()`)).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("passes, returns, and compares lambda values like named ones", () => {
    expect(
      executeTuff("fn apply(g : (I32) => I32, x : I32) => g(x); apply((y : I32) => y, 5)"),
    ).toEqual({ ok: true, value: 5 });
    expect(executeTuff("fn mk() : (I32) => I32 => (x : I32) => x; let m = mk(); m(3)")).toEqual({
      ok: true,
      value: 3,
    });
    expect(executeTuff("let f = (x : I32) => x; f == f")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let f = (x : I32) => x; let g = (y : I32) => y; f == g")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("refuses writes, borrows, views, and self-reference of captured names", () => {
    const rejected = [
      "let mut n = 0; let f = () => { n = 5; n }; f()",
      "let mut n = 0; let f = () => { n += 1 }; f()",
      "let mut arr = [1]; let f = () => { arr[0] = 9 }; f()",
      "let mut n = 0; let f = () => &mut n; f()",
      "let x = 5; let r = &x; let f = () => *r; f()",
      "let f = (x : I32) => f(x)",
      "let f = (x) => x",
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });
});

describe("duplicate parameter names", () => {
  test("rejects a duplicate in a lambda and in a named function", () => {
    const rejected = [
      "let f = (x : I32, x : I32) => x; f(1, 2)",
      "fn g(x : I32, x : I32) => x; g(1, 2)",
      "let f = (a : I32, b : I32, a : I32) => a; f(1, 2, 3)",
      "fn g() => { let f = (x : I32, x : I32) => x; f(1, 2) }; g()",
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
    const first = executeTuff("let f = (x : I32, x : I32) => x; f(1, 2)");
    if (!first.ok) expect(first.error.message).toContain("declared twice");
  });
});
