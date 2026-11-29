import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../src/index.ts";

describe("interpretTuff", () => {
  test("interprets an integer literal", () => {
    expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("interprets a sum of integer literals", () => {
    expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
  });

  test("interprets a sum without spaces", () => {
    expect(interpretTuff("1+2")).toEqual({ ok: true, value: 3 });
  });

  test("ignores surrounding whitespace", () => {
    expect(interpretTuff(" 1 + 2 ")).toEqual({ ok: true, value: 3 });
  });

  test("interprets a sum with subtraction", () => {
    expect(interpretTuff("2 + 3 - 4")).toEqual({ ok: true, value: 1 });
  });

  test("applies multiplication before addition", () => {
    expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
  });

  test("honors parentheses", () => {
    expect(interpretTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
  });

  test("interprets a negative literal", () => {
    expect(interpretTuff("-5")).toEqual({ ok: true, value: -5 });
  });

  test("interprets a unary minus after an operator", () => {
    expect(interpretTuff("1 + -2")).toEqual({ ok: true, value: -1 });
  });

  test("binds unary minus tighter than multiplication", () => {
    expect(interpretTuff("2 * -3")).toEqual({ ok: true, value: -6 });
  });

  test("returns an error for an unterminated unary minus", () => {
    expect(interpretTuff("-")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 1: expected an integer literal (close the expression with an integer literal or a parenthesized group)",
    });
  });

  test("honors brace grouping", () => {
    expect(interpretTuff("{ 2 + 3 } * 4")).toEqual({ ok: true, value: 20 });
  });

  test("performs integer division", () => {
    expect(interpretTuff("10 / 3")).toEqual({ ok: true, value: 3 });
  });

  test("truncates division toward zero", () => {
    expect(interpretTuff("1 / 2")).toEqual({ ok: true, value: 0 });
  });

  test("returns an error for division by zero", () => {
    expect(interpretTuff("1 / 0")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: division by zero (replace the divisor with a non-zero value)",
    });
  });

  test("returns an error for a double plus", () => {
    expect(interpretTuff("1 + +2")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 4: expected an integer literal after '+' (close the expression with an integer literal or a parenthesized group)",
    });
  });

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

  test("reassigns a mutable variable", () => {
    expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("returns an error when assigning to an immutable variable", () => {
    expect(interpretTuff("let x = 1; x = 2; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 11: variable 'x' is not mutable (declare it with 'let mut name = value' to allow reassignment)",
    });
  });

  test("returns an error when assigning to an undefined variable", () => {
    expect(interpretTuff("x = 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: undefined variable 'x' (declare it with 'let name = value' before using it)",
    });
  });

  test("interprets boolean literals as 1 and 0", () => {
    expect(interpretTuff("let x = true; x")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("let x = false; x")).toEqual({ ok: true, value: 0 });
  });

  test("returns an error when a boolean enters arithmetic", () => {
    expect(interpretTuff("true + true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("returns an error when assigning a boolean to an integer variable", () => {
    expect(interpretTuff("let mut x = 0; x = true; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 15: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("keeps a boolean's type across a block boundary", () => {
    expect(interpretTuff("let x = { true }; x + 1")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 20: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("lets a block return a boolean value", () => {
    expect(interpretTuff("let x = { true }; x")).toEqual({ ok: true, value: 1 });
  });

  test("keeps a boolean's type across nested blocks", () => {
    expect(interpretTuff("let x = { { true } }; x + 1")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 24: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("interprets logical or of boolean literals", () => {
    expect(interpretTuff("true || false")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("false || false")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("false || true")).toEqual({ ok: true, value: 1 });
  });

  test("short-circuits logical or when the left side is true", () => {
    expect(interpretTuff("true || 1 / 0")).toEqual({ ok: true, value: 1 });
  });

  test("returns an error when an integer enters logical or", () => {
    expect(interpretTuff("1 || true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: type mismatch: got int, expected bool (only booleans may be combined with '||' or assigned to boolean variables)",
    });
  });

  test("stores a logical or result in a boolean variable", () => {
    expect(interpretTuff("let x = true || false; x")).toEqual({
      ok: true,
      value: 1,
    });
  });
});
