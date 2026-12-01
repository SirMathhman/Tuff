import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";
describe("interpretTuff", () => {
  test("repeats a single-statement while body until the condition is false", () => {
    expect(interpretTuff("let mut x = 0; while (x < 4) x += 1; x")).toEqual({
      ok: true,
      value: 4,
    });
  });

  test("accepts a block as a while body", () => {
    expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual(
      {
        ok: true,
        value: 4,
      },
    );
  });

  test("never runs a while body whose condition is false", () => {
    expect(interpretTuff("let mut x = 0; while (false) x += 1; x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("yields no value from a while loop, so the tail expression wins", () => {
    expect(
      interpretTuff("let mut x = 0; while (x < 2) { x += 1; } x + 10"),
    ).toEqual({
      ok: true,
      value: 12,
    });
  });

  test("rejects a while body that assigns to a non-mutable variable", () => {
    expect(interpretTuff("let x = 0; while (x < 4) x += 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 25: variable 'x' is not mutable (declare it with 'let mut name = value' to allow reassignment)",
    });
  });

  test("requires a boolean while condition", () => {
    expect(interpretTuff("let mut x = 0; while (1) x += 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 15: type mismatch: got int, expected bool (the while loop's condition must be a boolean)",
    });
  });

  test("runs a nested while inside a block body", () => {
    expect(
      interpretTuff(
        "let mut x = 0; while (x < 3) { let mut y = 0; while (y < 2) y += 1; x += 1; } x",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("runs an if-statement with block branches as a while body", () => {
    expect(
      interpretTuff(
        "let mut x = 0; while (x < 4) if (x < 2) { x = x + 1; } else { x = x + 2; } x",
      ),
    ).toEqual({ ok: true, value: 4 });
  });

  test("reads a variable captured into a local inside a block body", () => {
    expect(
      interpretTuff(
        "let mut x = 0; while (x < 2) { let mut t = x; x = t + 1; } x",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("rejects a while loop with no body", () => {
    expect(interpretTuff("while (true)")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: expected a statement after the condition (give the loop a body: a '{ ... }' block or a single statement ending in ';')",
    });
  });
});
