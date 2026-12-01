import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";

describe("interpretTuff", () => {
  test("calls a function with typed parameters", () => {
    expect(
      interpretTuff("fn add(a : I32, b : I32) : I32 => a + b; add(3I32, 4I32)"),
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

  test("returns an eval diagnostic when a variable shadows a function name", () => {
    expect(
      interpretTuff("fn add(a : Int) : Int => a; let add = 5; add(1)"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 44: target of a call is not a function (call a name defined with 'fn', not a variable holding a number or array)",
    });
  });
});

describe("named-function this chaining", () => {
  test("chains method calls on a returned scope and reads its field", () => {
    expect(
      interpretTuff(
        "fn Counter() => { let mut value = 0; fn increment() => { value += 1; Counter.this } this } Counter().increment().increment().value",
      ),
    ).toEqual({ ok: true, value: 2 });
  });
});
