import { expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

test('interpretTuff("1") returns Ok(1)', () => {
  expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("1 + 2") returns Ok(3)', () => {
  expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff rejects empty and non-digit source", () => {
  expect(interpretTuff("").ok).toBe(false);
  expect(interpretTuff("1a").ok).toBe(false);
  expect(interpretTuff("-1").ok).toBe(false);
});

test("interpretTuff does not limit the exit code", () => {
  expect(interpretTuff("256")).toEqual({ ok: true, value: 256 });
  expect(interpretTuff("1 - 2")).toEqual({ ok: true, value: -1 });
});

test("interpretTuff applies precedence and integer division", () => {
  expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
  expect(interpretTuff("7 / 2")).toEqual({ ok: true, value: 3 });
  expect(interpretTuff("1 / 0").ok).toBe(false);
});
