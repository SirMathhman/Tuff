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
