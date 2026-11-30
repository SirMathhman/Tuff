import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../src/index.ts";

describe("interpretTuff", () => {
  test("reads fields of a struct literal", () => {
    expect(
      interpretTuff(
        "struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x + pt.y",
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
});
