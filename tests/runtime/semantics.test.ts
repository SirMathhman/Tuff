import { describe, expect, test } from "bun:test";
import { applyArithmetic } from "../../src/runtime/arithmetic.ts";

describe("shared arithmetic semantics", () => {
  test("computes the five operators", () => {
    expect(applyArithmetic("+", 2, 3)).toBe(5);
    expect(applyArithmetic("-", 2, 3)).toBe(-1);
    expect(applyArithmetic("*", 2, 3)).toBe(6);
    expect(applyArithmetic("/", 7, 2)).toBe(3);
    expect(applyArithmetic("/", -7, 2)).toBe(-3);
    expect(applyArithmetic("%", 7, 3)).toBe(1);
  });

  test("normalizes negative zero to zero", () => {
    expect(Object.is(applyArithmetic("*", -1, 0), -0)).toBe(false);
  });
});
