import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";

describe("interpretTuff", () => {
  test("reads fields of a struct literal", () => {
    expect(
      interpretTuff(
        "struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3I32, y : 4I32 }; pt.x + pt.y",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("accepts a struct literal without an annotation", () => {
    expect(
      interpretTuff(
        "struct P { a : Int, b : Bool } let p = P { a : 1, b : true }; p.a + 1",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("accepts fields in any order", () => {
    expect(
      interpretTuff(
        "struct P { x : Int, y : Int } let p = P { y : 4, x : 3 }; p.x + p.y",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("reads a field of a nested struct", () => {
    expect(
      interpretTuff(
        "struct Inner { v : Int } struct Outer { inner : Inner, n : Int } let o = Outer { inner : Inner { v : 5 }, n : 2 }; o.inner.v + o.n",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("indexes an array field of a struct", () => {
    expect(
      interpretTuff(
        "struct A { xs : [Int; 3] } let a = A { xs : [1, 2, 3] }; a.xs[0] + a.xs[1] + a.xs[2]",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("resolves a struct name in an 'is' check", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { x : 1 }; p is P"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("rejects an 'is' check against a non-struct type", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { x : 1 }; p is Int"),
    ).toEqual({ ok: true, value: 0 });
  });

  test("rejects a literal for an undefined struct", () => {
    expect(interpretTuff("let p = Point { x : 1 }; p.x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 8: undefined struct 'Point' (define it with 'struct Name { ... }' before using it)",
    });
  });

  test("rejects a literal with an unknown field", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { x : 1, y : 2 }; p.x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 40: struct 'P' has no field 'y' (name one of P's fields: x)",
    });
  });

  test("rejects a literal missing a field", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { y : 1 }; p.x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 33: struct 'P' has no field 'y' (name one of P's fields: x)",
    });
  });

  test("rejects a literal with a duplicate field", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { x : 1, x : 2 }; p.x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 40: duplicate field 'x' in a P literal (give each field exactly one value)",
    });
  });

  test("rejects a field value that mismatches its declared type", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { x : true }; p.x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 33: type mismatch: got bool, expected int (each field's value must satisfy its declared type)",
    });
  });

  test("rejects reading a field from a non-struct", () => {
    expect(interpretTuff("let n = 5; n.x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: cannot read a field from int (only struct values have fields)",
    });
  });

  test("rejects a struct used where a number is required", () => {
    expect(
      interpretTuff("struct P { x : Int } let p = P { x : 1 }; p + 1"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 44: type mismatch: got P, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("writes a mutable field and reads it back", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int, y : Int } let mut p = P { x : 1, y : 2 }; p.x = 5; p.x + p.y",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("updates a mutable field with a compound operator", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let mut p = P { x : 3 }; p.x += 4; p.x",
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  test("writes a nested mutable field through a chain", () => {
    expect(
      interpretTuff(
        "struct Inner { mut v : Int } struct Outer { inner : Inner, n : Int } let mut o = Outer { inner : Inner { v : 5 }, n : 2 }; o.inner.v = 9; o.inner.v + o.n",
      ),
    ).toEqual({ ok: true, value: 11 });
  });

  test("rejects a field write on a non-mutable binding", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let p = P { x : 1 }; p.x = 2; p.x",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 47: variable 'p' is not mutable (declare it with 'let mut name = value' to allow its fields to be written)",
    });
  });

  test("rejects writing a non-mutable field", () => {
    expect(
      interpretTuff(
        "struct P { x : Int } let mut p = P { x : 1 }; p.x = 2; p.x",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 47: field 'x' is not mutable (declare it with 'mut x : Type' in the struct definition to allow writes)",
    });
  });

  test("rejects a field write whose value mismatches the field's type", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let mut p = P { x : 1 }; p.x = true; p.x",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 51: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("rejects a field write naming an unknown field", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let mut p = P { x : 1 }; p.y = 2; p.x",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 51: struct 'P' has no field 'y' (name one of P's fields: x)",
    });
  });

  test("rejects a field write on a non-struct target", () => {
    expect(interpretTuff("let n = 5; n.x = 1;")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: cannot write a field of int (only struct values have fields)",
    });
  });

  test("keeps reading fields after a mutation", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int, y : Int } let mut p = P { x : 1, y : 2 }; p.x = 10; p.y * p.x",
      ),
    ).toEqual({ ok: true, value: 20 });
  });

  test("writes a mutable field inside a while body", () => {
    expect(
      interpretTuff(
        "struct C { mut n : Int } let mut c = C { n : 0 }; while (c.n < 3) { c.n += 1; } c.n",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("writes a captured mutable field from a function body", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let mut p = P { x : 1 }; fn bump() : Int => { p.x = 9; p.x }; bump()",
      ),
    ).toEqual({ ok: true, value: 9 });
  });
});
