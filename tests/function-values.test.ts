import { describe, expect, test } from "bun:test";
import { executeTuff } from "../index.ts";

describe("first-class function values end to end", () => {
  test("runs the motivating example", () => {
    expect(
      executeTuff(
        "fn add(first : I32, second : I32) : I32 => first + second; let func : (I32, I32) => I32 = add; func(3, 4)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("infers the function type without an annotation", () => {
    expect(
      executeTuff(
        "fn add(first : I32, second : I32) : I32 => first + second; let func = add; func(3, 4)",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("reassigns a function-typed variable to another function of the same type", () => {
    expect(
      executeTuff(
        "fn add(a : I32, b : I32) : I32 => a + b; fn sub(a : I32, b : I32) : I32 => a - b; let mut func = add; func = sub; func(5, 2)",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("supports a zero-parameter function type", () => {
    expect(executeTuff("fn answer() : Int => 42; let f : () => Int = answer; f()")).toEqual({
      ok: true,
      value: 42,
    });
  });

  test("nests function types in annotations and signatures", () => {
    expect(
      executeTuff(
        "fn double(x : I32) : I32 => x + x; fn curried(x : I32) : (I32) => I32 => double; fn applyNest(f : (I32) => (I32) => I32, n : I32) : I32 => { let g = f(n); g(n) }; applyNest(curried, 3)",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("passes a function value as an argument", () => {
    expect(
      executeTuff(
        "fn apply(f : (I32, I32) => I32, a : I32, b : I32) : I32 => f(a, b); fn add(first : I32, second : I32) : I32 => first + second; apply(add, 3, 4)",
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
      "fn add(first : I32, second : I32) : I32 => first + second; let func : (I32) => I32 = add; func",
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok)
      expect(mismatch.error.message).toContain("Initializer of 'func' has type (I32, I32) => I32");
    const arity = executeTuff(
      "fn add(first : I32, second : I32) : I32 => first + second; let func = add; func(3)",
    );
    expect(arity.ok).toBe(false);
    if (!arity.ok)
      expect(arity.error.message).toContain("Call through 'func' expects 2 arguments, got 1");
  });

  test("rejects calling a non-function and ending a program with a function", () => {
    const call = executeTuff("let n = 5; n(3)");
    expect(call.ok).toBe(false);
    if (!call.ok) expect(call.error.message).toContain("Cannot call a value of type number");
    const result = executeTuff("fn add(x : Int) : Int => x; add");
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
    const field = executeTuff("struct P { f : (Int) => Int }; P { f : 1 }");
    expect(field.ok).toBe(false);
    if (!field.ok) expect(field.error.message).toContain("cannot declare field 'f' with this type");
  });
});
