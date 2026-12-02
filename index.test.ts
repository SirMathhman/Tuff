import { expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

test('interpretTuff("1") returns Ok(1)', () => {
  expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff rejects empty and non-digit source", () => {
  expect(interpretTuff("").ok).toBe(false);
  expect(interpretTuff("1a").ok).toBe(false);
  expect(interpretTuff("-1").ok).toBe(false);
});

test("interpretTuff accepts 255 and rejects 256", () => {
  expect(interpretTuff("255")).toEqual({ ok: true, value: 255 });
  expect(interpretTuff("256").ok).toBe(false);
});
