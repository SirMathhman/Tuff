import { expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

test("interpretTuff interprets an integer literal", () => {
  expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("1 + 2") => 3', () => {
  expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
});

test('interpretTuff("2 + 3 - 4") => 1', () => {
  expect(interpretTuff("2 + 3 - 4")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("2 * 3 - 4") => 2', () => {
  expect(interpretTuff("2 * 3 - 4")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("2 + 3 * 4") => 14', () => {
  expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
});

test('interpretTuff("(2 + 3) * 4") => 20', () => {
  expect(interpretTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("{ 2 + 3 } * 4") => 20', () => {
  expect(interpretTuff("{ 2 + 3 } * 4")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("{ let x = 2 + 3; x } * 4") => 20', () => {
  expect(interpretTuff("{ let x = 2 + 3; x } * 4")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("let y = { let x = 2 + 3; x } * 4; y") => 20', () => {
  expect(interpretTuff("let y = { let x = 2 + 3; x } * 4; y")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("let mut x = 0; x = 1; x") => 1', () => {
  expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; let y = &mut x; *y = 1; x") => 1', () => {
  expect(interpretTuff("let mut x = 0; let y = &mut x; *y = 1; x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = 1; let y = &x; *y") => 1', () => {
  expect(interpretTuff("let x = 1; let y = &x; *y")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when assigning to a variable declared without mut", () => {
  const result = interpretTuff("let x = 0; x = 1; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain('immutable variable "x"');
});

test('interpretTuff("99999999999999999999 + 1") returns an error for integer overflow', () => {
  expect(interpretTuff("99999999999999999999 + 1").ok).toBe(false);
});

test("interpretTuff returns an error when repeated squaring leaves the safe integer range", () => {
  const squaring = "let mut x = 2; x = x * x; x = x * x; x = x * x; x = x * x; x = x * x; x = x * x; x";
  expect(interpretTuff(squaring).ok).toBe(false);
});

test("interpretTuff returns an error instead of throwing for deeply nested brackets", () => {
  const nested = "(".repeat(20000) + "1" + ")".repeat(20000);
  const result = interpretTuff(nested);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("nests deeper than");
});

test("interpretTuff returns an error with what, where, why and how for unsupported source", () => {
  const result = interpretTuff("abc");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain('"abc"');
  expect(result.error.where).toMatch(/^\w+\.ts: /);
  expect(result.error.why.length).toBeGreaterThan(0);
  expect(result.error.how.length).toBeGreaterThan(0);
});
