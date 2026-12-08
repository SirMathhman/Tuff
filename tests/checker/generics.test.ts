import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("generic functions", () => {
  test("a type argument substitutes the symbolic parameter", () => {
    expect(executeTuff("fn f<T>(x : T) => x; f<I32>(5)")).toEqual({ ok: true, value: 5 });
    expect(executeTuff("fn f<T>(x : T) => x; f<F64>(1.5)")).toEqual({ ok: true, value: 1.5 });
    expect(executeTuff("fn pick<T, U>(a : T, b : U) => a; pick<I32, F64>(1, 2.5)")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("one lowering serves every instantiation", () => {
    expect(
      executeTuff("fn f<T>(x : T) => x; fn g() => { let a = f<I32>(1); let b = f<U8>(2); a }; g()"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("the same type argument twice is allowed", () => {
    expect(executeTuff("fn f<T, U>(a : T, b : U) => a; f<I32, I32>(1, 2)")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("recursion defaults to the function's own parameters", () => {
    expect(
      executeTuff(
        "fn f<T>(x : T, again : Bool) : T => if (again) { f(x, false) } else { x }; f<I32>(5, true)",
      ),
    ).toEqual({ ok: true, value: 5 });
  });

  test("a type argument names an alias or a struct", () => {
    expect(executeTuff("type Count = I32; fn f<T>(x : T) => x; f<Count>(4)")).toEqual({
      ok: true,
      value: 4,
    });
    expect(
      executeTuff(
        "struct P { mut x : I32 } fn id<T>(x : T) => x; fn g() => { let p = P { x : 3 }; id<P>(p).x }; g()",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("pointer parameters substitute like scalars", () => {
    expect(
      executeTuff(
        "fn read<T>(x : *mut T) => *x; fn mk() => { let mut v : I32 = 9; read<I32>(&mut v) }; mk()",
      ),
    ).toEqual({ ok: true, value: 9 });
  });

  test("nested generics substitute the enclosing parameter", () => {
    expect(
      executeTuff("fn id<T>(x : T) => x; fn outer<T>(x : T) => id<T>(x); outer<I32>(7)"),
    ).toEqual({ ok: true, value: 7 });
  });
});

describe("generic function errors", () => {
  test("operations on a type parameter are rejected", () => {
    const add = executeTuff("fn f<T>(x : T) => x + 1");
    expect(add.ok).toBe(false);
    if (add.ok) return;
    expect(add.error.detail).toBe("type.overflow");
    expect(add.error.message).toContain("not ruled out");
    const neg = executeTuff("fn f<T>(x : T) => -x");
    expect(neg.ok).toBe(false);
    if (neg.ok) return;
    expect(neg.error.detail).toBe("type.overflow");
  });

  test("a bare call outside the function must name its type arguments", () => {
    const bare = executeTuff("fn f<T>(x : T) => x; fn g() => f(5); g()");
    expect(bare.ok).toBe(false);
    if (bare.ok) return;
    expect(bare.error.message).toContain("generic");
    expect(bare.error.message).toContain("supply 1 type argument");
  });

  test("type-argument arity is checked", () => {
    const few = executeTuff("fn f<T, U>(x : T) => x; f<I32>(5)");
    expect(few.ok).toBe(false);
    if (few.ok) return;
    expect(few.error.message).toContain("expects 2 type arguments, got 1");
    const none = executeTuff("fn f(x : I32) => x; f<I32>(5)");
    expect(none.ok).toBe(false);
    if (none.ok) return;
    expect(none.error.message).toContain("takes no type arguments");
  });

  test("value arguments are still arity-checked", () => {
    const many = executeTuff("fn f<T>(x : T) => x; f<I32>(5, 6)");
    expect(many.ok).toBe(false);
    if (many.ok) return;
    expect(many.error.message).toContain("expects 1 argument, got 2");
  });

  test("an unknown type argument is rejected", () => {
    const unknown = executeTuff("fn f<T>(x : T) => x; f<Nope>(5)");
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.error.message).toContain("Unknown type 'Nope'");
  });

  test("value calls take no type arguments", () => {
    const via = executeTuff("fn f<T>(x : T) => x; let g = f; g<I32>(5)");
    expect(via.ok).toBe(false);
    if (via.ok) return;
    expect(via.error.message).toContain("Cannot supply type arguments");
  });

  test("equality on type parameters is rejected", () => {
    const same = executeTuff("fn f<T>(x : T, y : T) => x == y; f<I32>(1, 2)");
    expect(same.ok).toBe(false);
    const different = executeTuff("fn f<T>(x : T, y : T) => x != y; f<I32>(1, 2)");
    expect(different.ok).toBe(false);
    // Struct comparison is a static error directly; the generic path must not
    // compile it to an identity comparison the language refuses to define.
    const viaStruct = executeTuff(
      "fn f<T>(x : T, y : T) => x == y; struct P { mut x : I32 } let p = P { x : 1 }; f<P>(p, p)",
    );
    expect(viaStruct.ok).toBe(false);
  });
});
