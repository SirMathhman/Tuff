import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../src/index.ts";

describe("interpretTuff", () => {
  test("calls a function with typed parameters", () => {
    expect(
      interpretTuff("fn add(a : I32, b : I32) : I32 => a + b; add(3, 4)"),
    ).toEqual({ ok: true, value: 7 });
  });

  test("rejects a call whose argument mismatches its parameter type", () => {
    expect(
      interpretTuff("fn add(a : Int, b : Int) : Int => a + b; add(1, true)"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 48: type mismatch: got bool, expected int (each argument's type must satisfy its parameter's type)",
    });
  });
});
