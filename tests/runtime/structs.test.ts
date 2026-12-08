import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, TIMES, plusFor } from "../prelude.ts";

describe("struct declarations end to end", () => {
  test("runs the motivating example", () => {
    const source =
      PLUS +
      "struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; plus(pt.x, pt.y)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 7 });
  });

  test("infers the struct type from the name without an annotation", () => {
    // Unsuffixed literals adopt the declared field widths.
    expect(
      executeTuff(PLUS + "struct P { a : U8, b : I32 } let p = P { a : 1, b : 2 }; plus(p.b, 5)"),
    ).toEqual({ ok: true, value: 7 });
    expect(
      executeTuff(plusFor("U8") + "struct P { a : U8 } let p = P { a : 2 }; plusU8(p.a, 1U8)"),
    ).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("writes fields only when both the variable and the field are 'mut'", () => {
    const source =
      PLUS +
      TIMES +
      "struct S { mut a : I32, b : I32 } let mut s = S { a : 1, b : 2 }; s.a = plus(s.a, 5); plus(times(s.a, 10), s.b)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 62 });
    const immutableVar = executeTuff("struct S { mut a : I32 } let s = S { a : 1 }; s.a = 9");
    expect(immutableVar.ok).toBe(false);
    if (!immutableVar.ok) {
      expect(immutableVar.error.message).toContain(
        "Cannot assign to a field of immutable variable 's'",
      );
    }
    const immutableField = executeTuff("struct S { a : I32 } let mut s = S { a : 1 }; s.a = 9");
    expect(immutableField.ok).toBe(false);
    if (!immutableField.ok) {
      expect(immutableField.error.message).toContain("Field 'a' of 'S' is not mutable");
    }
  });
});

describe("struct mutability, copying, and rejected surfaces", () => {
  test("compound field writes obey the same dual mutability gate", () => {
    const immutableVar = executeTuff("struct S { mut a : I32 } let s = S { a : 1 }; s.a += 1");
    expect(immutableVar.ok).toBe(false);
    if (!immutableVar.ok) {
      expect(immutableVar.error.message).toContain(
        "Cannot assign to a field of immutable variable 's'",
      );
    }
    const immutableField = executeTuff("struct S { a : I32 } let mut s = S { a : 1 }; s.a += 1");
    expect(immutableField.ok).toBe(false);
    if (!immutableField.ok)
      expect(immutableField.error.message).toContain("Field 'a' of 'S' is not mutable");
  });

  test("copies structs on read so mutations do not leak", () => {
    const source =
      "struct S { mut x : I32 } let mut s = S { x : 1 }; let mut copy = s; copy.x = 9; s.x";
    expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
  });

  test("collects declarations before checking so any order works", () => {
    const usedFirst = PLUS + "let mut s = S { a : 4 }; struct S { mut a : I32 }; plus(s.a, 1)";
    expect(executeTuff(usedFirst)).toEqual({ ok: true, value: 5 });
    const nested =
      "let n = if (1 == 1) { struct Q { v : I32 } let q = Q { v : 6 }; q.v } else { 0I32 }; n";
    expect(executeTuff(nested)).toEqual({ ok: true, value: 6 });
  });

  test("rejects duplicate struct names", () => {
    const failed = executeTuff("struct P { x : I32 } struct P { y : I32 } 0");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.message).toContain("Struct 'P' is declared twice");
    }
  });

  test("checks literals against the declared fields", () => {
    const unknown = executeTuff("struct P { x : I32 } Point { x : 1 }");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.message).toContain("Unknown struct 'Point'");
    const extra = executeTuff("struct P { x : I32 } P { x : 1, z : 2 }");
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.error.message).toContain("Struct 'P' has no field 'z'");
    const missing = executeTuff("struct P { x : I32, y : I32 } P { x : 1 }");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.message).toContain("does not write 'y'");
    const twice = executeTuff("struct P { x : I32 } P { x : 1, x : 2 }");
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.error.message).toContain("writes 'x' twice");
  });

  test("reads fields of struct-typed values only where they exist", () => {
    const onScalar = executeTuff("let x = 1; x.foo");
    expect(onScalar.ok).toBe(false);
    if (!onScalar.ok) expect(onScalar.error.message).toContain("Only structs have fields");
    const unknownField = executeTuff("struct P { x : I32 } let p = P { x : 1 }; p.z");
    expect(unknownField.ok).toBe(false);
    if (!unknownField.ok) expect(unknownField.error.message).toContain("has no field 'z'");
  });

  test("rejects comparing whole structs with a coded diagnostic", () => {
    const source = "struct P { x : I32 } let p = P { x : 1 }; let q = P { x : 2 }; p == q";
    const failed = executeTuff(source);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.detail).toBe("type.structUnsupported");
      expect(failed.error.message).toContain("Cannot compare P with P using '=='");
    }
  });

  test("keeps nesting out of scope but lets structs cross the boundary", () => {
    const nested = executeTuff("struct A { v : I32 } struct B { a : A } 0");
    expect(nested.ok).toBe(false);
    if (!nested.ok) {
      expect(nested.error.message).toContain("cannot declare field 'a' with struct type 'A'");
    }
    // A struct parameter crosses by value: the body reads its copy.
    expect(executeTuff("struct P { x : I32 } fn f(p : P) : I32 => p.x; f(P { x : 4 })")).toEqual({
      ok: true,
      value: 4,
    });
    const result = executeTuff("struct P { x : I32 } P { x : 1 }");
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error.message).toContain("Expected a numeric value, got a struct");
  });
});

describe("struct names are disjoint from base type names", () => {
  test("rejects a struct named Char", () => {
    const result = executeTuff("struct Char { x : I32 }; 0");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("cannot use a base type name");
    }
  });

  test("rejects a struct named Int", () => {
    const result = executeTuff("struct Int { x : I32 }; 0");
    expect(result.ok).toBe(false);
  });

  test("a struct whose rendered name matches a scalar is not that scalar", () => {
    const result = executeTuff("struct number { x : I32 }; let n : I32 = number { x : 1 }; n");
    expect(result.ok).toBe(false);
  });

  test("Char-typed parameters reject struct values of a colliding name", () => {
    const result = executeTuff("fn f(c : Char) => c; struct Char { x : I32 }; f(Char { x : 1 })");
    expect(result.ok).toBe(false);
  });
});

describe("structs crossing the call boundary", () => {
  test("passes a struct to a parameter and reads its fields", () => {
    expect(
      executeTuff(
        "struct Point { mut x : I32, y : I32 } fn f(p : Point) : I32 => p.y; f(Point { x : 5, y : 6 })",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("passes a copy, so the callee never reaches the caller's storage", () => {
    const head =
      "struct Point { mut x : I32 } fn f(p : Point) : I32 => { let mut c = p; c.x = 99; c.x }; let pt = Point { x : 1 }";
    // The body writes its own mutable copy and returns it.
    expect(executeTuff(`${head}; f(pt)`)).toEqual({ ok: true, value: 99 });
    // The caller's struct is untouched by the call.
    expect(executeTuff(`${head}; f(pt); pt.x`)).toEqual({ ok: true, value: 1 });
  });

  test("rejects writing through a struct parameter's fields", () => {
    const failed = executeTuff(
      "struct Point { mut x : I32 } fn f(p : Point) : I32 => { p.x = 1; p.x }",
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok)
      expect(failed.error.message).toContain("Cannot assign to a field of immutable variable 'p'");
  });

  test("returns structs from functions, annotated and inferred", () => {
    expect(
      executeTuff("struct Point { mut x : I32 } fn f() : Point => Point { x : 5 }; f().x"),
    ).toEqual({ ok: true, value: 5 });
    expect(executeTuff("struct Point { mut x : I32 } fn f() => Point { x : 5 }; f().x")).toEqual({
      ok: true,
      value: 5,
    });
    // A result crosses into another call like any value.
    expect(
      executeTuff(
        "struct Point { mut x : I32 } fn g(p : Point) : I32 => p.x; fn f() : Point => Point { x : 3 }; g(f())",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("passes generic struct instantiations, including type parameters", () => {
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } fn f(p : Pair<I32>) : I32 => p.x; f(Pair<I32> { x : 7 })",
      ),
    ).toEqual({ ok: true, value: 7 });
    expect(
      executeTuff(
        "struct Pair<T> { mut x : T } fn g<T>(p : Pair<T>) : T => p.x; g<I32>(Pair<I32> { x : 8 })",
      ),
    ).toEqual({ ok: true, value: 8 });
  });

  test("passes structs through function values and function-type annotations", () => {
    expect(
      executeTuff(
        "struct Point { mut x : I32 } fn id(p : Point) : I32 => p.x; let g : (Point) => I32 = id; g(Point { x : 4 })",
      ),
    ).toEqual({ ok: true, value: 4 });
  });
});
