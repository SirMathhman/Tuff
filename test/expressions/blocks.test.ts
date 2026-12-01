import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";

describe("interpretTuff", () => {
  test("returns an error for an undefined variable", () => {
    expect(interpretTuff("abc")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: undefined variable 'abc' (declare it with 'let name = value' before using it)",
    });
  });

  test("binds a variable in a block and uses it", () => {
    expect(interpretTuff("{ let x = 5; x } * 4")).toEqual({
      ok: true,
      value: 20,
    });
  });

  test("supports multiple statements in a block", () => {
    expect(interpretTuff("{ let a = 1; let b = 2; a + b }")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("allows let at top level", () => {
    expect(interpretTuff("let x = 5; x + 1")).toEqual({ ok: true, value: 6 });
  });

  test("accepts a type annotation that matches the initializer", () => {
    expect(interpretTuff("let x : Bool = true; x")).toEqual({
      ok: true,
      value: 1,
    });
    expect(interpretTuff("let x : Int = 5; x")).toEqual({
      ok: true,
      value: 5,
    });
    expect(interpretTuff("let mut x : Int = 0; x += 2; x")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("returns an error when the initializer's type mismatches the annotation", () => {
    expect(interpretTuff("let x : Int = true; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got bool, expected int (the initializer's type must match the declared type)",
    });
    expect(interpretTuff("let x : Bool = 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected bool (the initializer's type must match the declared type)",
    });
  });

  test("returns an error when the annotation names a non-type", () => {
    expect(interpretTuff("let x : Foo = 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 8: expected a type name after ':' (name the expected type: 'Int' or 'Bool')",
    });
  });
});
