import { describe, expect, test } from "bun:test";
import { interpretTuff } from "../../src/index.ts";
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
        "invalid Tuff source at position 1: expected an expression (an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression)",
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
        "invalid Tuff source at position 4: expected an expression after '+' (an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression)",
    });
  });

  test("returns an error for division by zero in a compound operator", () => {
    expect(interpretTuff("let mut x = 1; x /= 0; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: division by zero (replace the divisor with a non-zero value)",
    });
  });
});
