import { describe, expect, test } from "bun:test";
import { applyArithmetic } from "../../src/runtime/arithmetic.ts";
import { checkArrayIndex } from "../../src/runtime/indexing.ts";
import {
  isRuntimeCarrier,
  makeRuntimeCarrier,
  throwRuntimeCarrier,
  diagnostic,
} from "../../src/diagnostic/diagnostic.ts";

const SPAN = { start: 0, end: 1 };

describe("shared arithmetic semantics", () => {
  test("computes the five operators", () => {
    expect(applyArithmetic("+", 2, 3, SPAN)).toEqual({ ok: true, value: 5 });
    expect(applyArithmetic("-", 2, 3, SPAN)).toEqual({ ok: true, value: -1 });
    expect(applyArithmetic("*", 2, 3, SPAN)).toEqual({ ok: true, value: 6 });
    expect(applyArithmetic("/", 7, 2, SPAN)).toEqual({ ok: true, value: 3 });
    expect(applyArithmetic("/", -7, 2, SPAN)).toEqual({ ok: true, value: -3 });
    expect(applyArithmetic("%", 7, 3, SPAN)).toEqual({ ok: true, value: 1 });
  });

  test("rejects a zero divisor on division and modulo", () => {
    const div = applyArithmetic("/", 5, 0, SPAN);
    expect(div.ok).toBe(false);
    if (!div.ok) expect(div.error.message).toContain("Division by zero");
    const mod = applyArithmetic("%", 5, 0, SPAN);
    expect(mod.ok).toBe(false);
    if (!mod.ok) expect(mod.error.message).toContain("Modulo by zero");
  });

  test("reports overflow outside the safe-integer range", () => {
    const overflow = applyArithmetic("*", Number.MAX_SAFE_INTEGER, 2, SPAN);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.error.message).toContain("Integer overflow");
  });

  test("normalizes negative zero to zero", () => {
    const result = applyArithmetic("*", -1, 0, SPAN);
    expect(result.ok).toBe(true);
    if (result.ok) expect(Object.is(result.value, -0)).toBe(false);
  });
});

describe("shared index bounds semantics", () => {
  test("accepts an in-range position", () => {
    expect(checkArrayIndex(3, 0, SPAN)).toEqual({ ok: true, value: 0 });
    expect(checkArrayIndex(3, 2, SPAN)).toEqual({ ok: true, value: 2 });
  });

  test("rejects positions outside the storage with a sized message", () => {
    const high = checkArrayIndex(3, 3, SPAN);
    expect(high.ok).toBe(false);
    if (!high.ok) {
      expect(high.error.message).toContain("Array index 3 is out of range");
      expect(high.error.message).toContain("the array holds 3 elements");
    }
    const negative = checkArrayIndex(3, -1, SPAN);
    expect(negative.ok).toBe(false);
    const fractional = checkArrayIndex(3, 1.5, SPAN);
    expect(fractional.ok).toBe(false);
  });

  test("uses the singular noun for a one-element storage", () => {
    const out = checkArrayIndex(1, 1, SPAN);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.message).toContain("the array holds 1 element,");
  });
});

describe("runtime diagnostic carrier", () => {
  test("brands a diagnostic and recognises the carrier", () => {
    const diag = diagnostic("boom", "why", "fix", SPAN);
    const carrier = makeRuntimeCarrier(diag);
    expect(isRuntimeCarrier(carrier)).toBe(true);
    expect(carrier.diagnostic).toBe(diag);
    expect(isRuntimeCarrier("a string")).toBe(false);
    expect(isRuntimeCarrier(new Error("no"))).toBe(false);
    expect(isRuntimeCarrier(undefined)).toBe(false);
  });

  test("throws a carrier the boundary can recover", () => {
    const diag = diagnostic("boom", "why", "fix", SPAN);
    let thrown: unknown;
    try {
      throwRuntimeCarrier(diag);
    } catch (error) {
      thrown = error;
    }
    expect(isRuntimeCarrier(thrown)).toBe(true);
    if (isRuntimeCarrier(thrown)) expect(thrown.diagnostic).toBe(diag);
  });
});
