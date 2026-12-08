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

describe("generic type aliases", () => {
  test("type arguments instantiate every target shape", () => {
    expect(executeTuff("type Pair<T> = (T, T); let p : Pair<I32> = (1, 2); p.0")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("type Both<T, U> = (T, U); let b : Both<I32, F64> = (1, 2.5); b.1")).toEqual(
      { ok: true, value: 2.5 },
    );
    expect(executeTuff("type Num<T> = T; let x : Num<I32> = 5; x")).toEqual({ ok: true, value: 5 });
    expect(executeTuff("type Row<T> = [T; 2]; let r : Row<I32> = [1, 2]; r[1]")).toEqual({
      ok: true,
      value: 2,
    });
    expect(
      executeTuff("type Op<T> = (T) => T; fn g(x : I32) => x; let f : Op<I32> = g; f(1)"),
    ).toEqual({ ok: true, value: 1 });
    expect(
      executeTuff(
        "type Ptr<T> = *mut T; fn f(p : Ptr<I32>) => *p; fn g() => { let mut v : I32 = 9; f(&mut v) }; g()",
      ),
    ).toEqual({ ok: true, value: 9 });
  });

  test("instantiations chain through generic and plain aliases", () => {
    expect(
      executeTuff(
        "type Pair<T> = (T, T); type Wrapper<T> = Pair<T>; let w : Wrapper<I32> = (1, 2); w.1",
      ),
    ).toEqual({ ok: true, value: 2 });
    expect(
      executeTuff(
        "type Pair<T> = (T, T); type P2<T> = Pair<T>; type P3<T> = P2<T>; let p : P3<I32> = (1, 2); p.1",
      ),
    ).toEqual({ ok: true, value: 2 });
    expect(
      executeTuff(
        "type Op<T> = (T) => T; type FnOp = Op<I32>; fn g(x : I32) => x; let f : FnOp = g; f(2)",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("type arguments name aliases, structs, and each other", () => {
    expect(
      executeTuff("type Count = I32; type Pair<T> = (T, T); let p : Pair<Count> = (1, 2); p.0"),
    ).toEqual({ ok: true, value: 1 });
    expect(
      executeTuff("struct P { mut x : I32 } type Box<T> = T; let b : Box<P> = P { x : 3 }; b.x"),
    ).toEqual({ ok: true, value: 3 });
    expect(executeTuff("type Both<T, U> = (T, U); let b : Both<I32, I32> = (1, 2); b.1")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("an instantiation resolves its arguments where it is written", () => {
    // Pair's parameter T and the enclosing function's parameter T share a
    // name: the written argument resolves in the use site's scope, not the
    // alias's own.
    expect(
      executeTuff(
        "type Pair<T> = (T, T); fn f<T>(x : T) => { let p : Pair<T> = (x, x); p.0 }; f<I32>(5)",
      ),
    ).toEqual({ ok: true, value: 5 });
    expect(
      executeTuff("type Pair<T> = (T, T); let t : (Pair<I32>, I32) = ((1, 2), 3); t.0.1"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("a struct field takes the scalar an instantiation expands to", () => {
    expect(
      executeTuff("type Num<T> = T; struct S { mut x : Num<I32> } let s = S { x : 1 }; s.x"),
    ).toEqual({ ok: true, value: 1 });
  });
});

describe("generic type alias errors", () => {
  test("a bare use must name its type arguments", () => {
    const bare = executeTuff("type Pair<T> = (T, T); let p : Pair = (1, 2); p.0");
    expect(bare.ok).toBe(false);
    if (bare.ok) return;
    expect(bare.error.message).toContain("generic");
    expect(bare.error.message).toContain("supply 1 type argument");
  });

  test("a use names every type argument exactly once", () => {
    const many = executeTuff("type Pair<T> = (T, T); let p : Pair<I32, U8> = (1, 2); p.0");
    expect(many.ok).toBe(false);
    if (many.ok) return;
    expect(many.error.message).toContain("expects 1 type argument, got 2");
    const few = executeTuff("type Both<T, U> = (T, U); let b : Both<I32> = (1, 2); b.0");
    expect(few.ok).toBe(false);
    if (few.ok) return;
    expect(few.error.message).toContain("expects 2 type arguments, got 1");
  });

  test("type arguments on a non-generic name are rejected", () => {
    const plain = executeTuff("type Count = I32; let x : Count<I32> = 5; x");
    expect(plain.ok).toBe(false);
    if (plain.ok) return;
    expect(plain.error.message).toContain("'Count' takes no type arguments");
    const base = executeTuff("let x : I32<I32> = 5; x");
    expect(base.ok).toBe(false);
    if (base.ok) return;
    expect(base.error.message).toContain("'I32' takes no type arguments");
    const viaStruct = executeTuff("struct P { mut x : I32 } let p : P<I32> = P { x : 1 }; p.x");
    expect(viaStruct.ok).toBe(false);
    if (viaStruct.ok) return;
    expect(viaStruct.error.message).toContain("'P' takes no type arguments");
  });

  test("a recursive instantiation is rejected", () => {
    const self = executeTuff("type A<T> = A<T>; 0");
    expect(self.ok).toBe(false);
    if (self.ok) return;
    expect(self.error.message).toContain("is recursive");
    // The cycle closes through an instantiation's argument, so the argument's
    // name counts as a reference the walk sees.
    const viaArg = executeTuff("type X = Y<X>; type Y<T> = (T, T); 0");
    expect(viaArg.ok).toBe(false);
    if (viaArg.ok) return;
    expect(viaArg.error.message).toContain("is recursive");
  });

  test("an unknown type argument is rejected", () => {
    const unknown = executeTuff("type Pair<T> = (T, T); let p : Pair<Nope> = (1, 2); p.0");
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.error.message).toContain("Unknown type 'Nope'");
  });

  test("an instantiation obeys the boundary rules it expands to", () => {
    // An array-naming alias expands to an array parameter, which crosses now.
    expect(
      executeTuff("type Row<T> = [T; 2]; fn f(r : Row<I32>) : I32 => r[1]; f([5, 6])"),
    ).toEqual({ ok: true, value: 6 });
    const tuple = executeTuff("type Pair<T> = (T, T); fn f(p : Pair<I32>) => 1; f((1, 2))");
    expect(tuple.ok).toBe(false);
    if (tuple.ok) return;
    expect(tuple.error.message).toContain("cannot mention a tuple");
    const field = executeTuff("type Row<T> = [T; 2]; struct S { mut r : Row<I32> } 0");
    expect(field.ok).toBe(false);
    if (field.ok) return;
    expect(field.error.message).toContain("struct fields hold plain scalar values");
  });
});

describe("generic alias gates at declaration positions", () => {
  test("type arguments on a base name or parameter are rejected in signatures and fields", () => {
    const inSignature = executeTuff("fn f(x : I32<I32>) => x; f(1)");
    expect(inSignature.ok).toBe(false);
    if (inSignature.ok) return;
    expect(inSignature.error.message).toContain("takes no type arguments");
    const inField = executeTuff("struct P { mut x : I32<U8> } let p = P { x : 1 }; p.x");
    expect(inField.ok).toBe(false);
    if (inField.ok) return;
    expect(inField.error.message).toContain("takes no type arguments");
    const onParam = executeTuff("fn f<T>(x : T<I32>) => x; f<I32>(1)");
    expect(onParam.ok).toBe(false);
    if (onParam.ok) return;
    expect(onParam.error.message).toContain("takes no type arguments");
  });

  test("unresolved alias instantiations in signatures name the alias, not a struct", () => {
    const bare = executeTuff("type Box<T> = T; fn f(x : Box) => x; f<I32>(1)");
    expect(bare.ok).toBe(false);
    if (bare.ok) return;
    expect(bare.error.message).toContain("supply 1 type argument");
    const short = executeTuff("type P2<T, U> = (T, U); fn f(x : P2<I32>) => x; f(1, 2)");
    expect(short.ok).toBe(false);
    if (short.ok) return;
    expect(short.error.message).toContain("expects 2 type arguments");
    const plain = executeTuff("type Count = I32; fn f(x : Count<I32>) => x; f(1)");
    expect(plain.ok).toBe(false);
    if (plain.ok) return;
    expect(plain.error.message).toContain("takes no type arguments");
    const field = executeTuff("type Box<T> = T; struct P { mut x : Box } let p = P { x : 1 }; p.x");
    expect(field.ok).toBe(false);
    if (field.ok) return;
    expect(field.error.message).toContain("supply 1 type argument");
  });
});

describe("generic structs", () => {
  test("instantiations read and write their fields", () => {
    expect(
      executeTuff(
        "struct Pair<T> { mut first : T, mut second : T } let p = Pair<I32> { first : 1, second : 2 }; p.first",
      ),
    ).toEqual({ ok: true, value: 1 });
    expect(
      executeTuff("struct Box<T> { mut x : T } let mut b = Box<I32> { x : 1 }; b.x = 7; b.x"),
    ).toEqual({ ok: true, value: 7 });
  });

  test("several parameters and float fields instantiate", () => {
    expect(
      executeTuff(
        "struct Both<T, U> { mut x : T, mut y : U } let b = Both<I32, F64> { x : 1, y : 2.5 }; b.y",
      ),
    ).toEqual({ ok: true, value: 2.5 });
  });

  test("a struct value copies on assignment", () => {
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } let a = Pair<I32> { x : 1 }; let mut b = a; b.x = 9; a.x",
      ),
    ).toEqual({ ok: true, value: 1 });
  });

  test("instantiations flow through return, match, and tuple positions", () => {
    expect(
      executeTuff("struct Pair<T> { mut x : T } fn mk() => Pair<I32> { x : 3 }; mk().x"),
    ).toEqual({ ok: true, value: 3 });
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } fn f(n : I32) : I32 => { let p = match (n) { case 1 => Pair<I32> { x : 10 }; case _ => Pair<I32> { x : 20 }; }; p.x }; f(1)",
      ),
    ).toEqual({ ok: true, value: 10 });
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } let t : (Pair<I32>, I32) = (Pair<I32> { x : 1 }, 2); t.0.x",
      ),
    ).toEqual({ ok: true, value: 1 });
  });

  test("arguments name aliases, and annotations instantiate", () => {
    expect(
      executeTuff(
        "type Count = I32; struct Pair<T> { mut x : T } let p = Pair<Count> { x : 7 }; p.x",
      ),
    ).toEqual({ ok: true, value: 7 });
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } type P<T> = Pair<T>; let p : P<I32> = Pair<I32> { x : 6 }; p.x",
      ),
    ).toEqual({ ok: true, value: 6 });
    expect(
      executeTuff("struct Pair<T> { mut x : T } let p : Pair<I32> = Pair<I32> { x : 4 }; p.x"),
    ).toEqual({ ok: true, value: 4 });
  });
});

describe("generic struct errors", () => {
  test("a bare literal must name its type arguments", () => {
    const bare = executeTuff("struct Pair<T> { mut x : T } let p = Pair { x : 1 }; p.x");
    expect(bare.ok).toBe(false);
    if (bare.ok) return;
    expect(bare.error.message).toContain("generic");
    expect(bare.error.message).toContain("supply 1 type argument");
    const annotation = executeTuff(
      "struct Pair<T> { mut x : T } let p : Pair = Pair<I32> { x : 1 }; p.x",
    );
    expect(annotation.ok).toBe(false);
    if (annotation.ok) return;
    expect(annotation.error.message).toContain("supply 1 type argument");
  });

  test("a use names every type argument exactly once", () => {
    const few = executeTuff("struct Both<T, U> { mut x : T } let b = Both<I32> { x : 1 }; b.x");
    expect(few.ok).toBe(false);
    if (few.ok) return;
    expect(few.error.message).toContain("expects 2 type arguments, got 1");
  });

  test("a struct argument cannot instantiate a field", () => {
    const result = executeTuff(
      "struct Inner { mut x : I32 } struct Outer<T> { mut y : T } let o = Outer<Inner> { y : Inner { x : 5 } }; o.y.x",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("cannot be instantiated with struct 'Inner'");
  });

  test("type arguments on a plain struct are rejected", () => {
    const annotation = executeTuff(
      "struct Plain { mut x : I32 } let p : Plain<I32> = Plain { x : 1 }; p.x",
    );
    expect(annotation.ok).toBe(false);
    if (annotation.ok) return;
    expect(annotation.error.message).toContain("'Plain' takes no type arguments");
    const literal = executeTuff("struct Plain { mut x : I32 } let p = Plain<I32> { x : 1 }; p.x");
    expect(literal.ok).toBe(false);
    if (literal.ok) return;
    expect(literal.error.message).toContain("'Plain' takes no type arguments");
  });

  test("a generic struct crosses the call boundary as an instantiation", () => {
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } fn f(p : Pair<I32>) : I32 => p.x; f(Pair<I32> { x : 7 })",
      ),
    ).toEqual({ ok: true, value: 7 });
    // A bare generic name still demands its type arguments.
    const bare = executeTuff("struct Pair<T> { mut x : T } fn f(p : Pair) => 1");
    expect(bare.ok).toBe(false);
    if (!bare.ok) expect(bare.error.message).toContain("supply 1 type argument");
  });

  test("instantiations of different arguments are different types", () => {
    const mismatch = executeTuff(
      "struct Pair<T> { mut x : T } let a = Pair<I32> { x : 1 }; let b : Pair<F64> = a; b.x",
    );
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) return;
    expect(mismatch.error.message).toContain("Pair<I32>");
    expect(mismatch.error.message).toContain("Pair<F64>");
  });

  test("literal diagnostics quote the written instantiation", () => {
    const unknown = executeTuff(
      "struct Pair<T> { mut x : T, mut y : T } let p = Pair<I32> { z : 1 }; p.x",
    );
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.error.message).toContain("inside 'Pair<I32> { ... }'");
    const missing = executeTuff(
      "struct Pair<T> { mut x : T, mut y : T } let p = Pair<I32> { x : 1 }; p.x",
    );
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error.message).toContain("inside 'Pair<I32> { ... }'");
  });
});

describe("generic struct argument kinds", () => {
  test("a reference argument is rejected at the literal and the annotation", () => {
    // The field model holds scalars: the struct-argument rejection must cover
    // every non-scalar kind, not just structs. Before the fix these programs
    // reached the runtime and threw an internal fault.
    const viaLiteral = executeTuff(
      "type R = *I32; struct Pair<T> { mut x : T } let n = 5; let p = Pair<R> { x : &n }; *p.x",
    );
    expect(viaLiteral.ok).toBe(false);
    if (viaLiteral.ok) return;
    expect(viaLiteral.error.message).toContain("cannot be instantiated with");
    const viaAnnotation = executeTuff(
      "type R = *I32; struct Pair<T> { mut x : T } let p : Pair<R> = 5; p.x",
    );
    expect(viaAnnotation.ok).toBe(false);
    if (viaAnnotation.ok) return;
    expect(viaAnnotation.error.message).toContain("cannot be instantiated with");
  });

  test("an array or slice argument is rejected", () => {
    const viaArray = executeTuff(
      "type A = [I32; 2]; struct Pair<T> { mut x : T } let p = Pair<A> { x : [1, 2] }; p.x[0]",
    );
    expect(viaArray.ok).toBe(false);
    if (viaArray.ok) return;
    expect(viaArray.error.message).toContain("cannot be instantiated with");
    const viaSlice = executeTuff(
      "type S = *[I32]; struct Pair<T> { mut x : T } let xs = [1, 2]; let p = Pair<S> { x : &xs }; p.x.length",
    );
    expect(viaSlice.ok).toBe(false);
    if (viaSlice.ok) return;
    expect(viaSlice.error.message).toContain("cannot be instantiated with");
  });

  test("a type parameter still stands in a field inside the enclosing function", () => {
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } fn f<T>(v : T) => { let p = Pair<T> { x : v }; p.x }; f<I32>(5)",
      ),
    ).toEqual({ ok: true, value: 5 });
  });
});
