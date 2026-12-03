import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff gives a suffixed literal its value", () => {
  expect(interpretTuff("100U8")).toEqual({ ok: true, value: 100 });
});

test("interpretTuff rejects a literal outside its suffix's range", () => {
  expect(interpretTuff("300U8")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 0 } });
});

test("interpretTuff rejects a result outside the range of its type", () => {
  expect(interpretTuff("255U8 + 1")).toMatchObject({ ok: false, error: { kind: "overflow", position: 6 } });
});

test("interpretTuff gives an Int operand the type of the typed operand", () => {
  expect(interpretTuff("1U8 + 1")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("1U8 == 1")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff widens two different number types to the narrowest type holding both", () => {
  expect(interpretTuff("200U8 + 100I8")).toEqual({ ok: true, value: 300 });
});

test("interpretTuff rejects two number types that no type holds together", () => {
  expect(interpretTuff("1U64 + 1I64")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 5 } });
});

test("interpretTuff rejects a negative literal outside the range of an unsigned type", () => {
  expect(interpretTuff("-100U8")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 1 } });
});

test("interpretTuff converts an Int assigned to a typed variable, and rejects a different typed value", () => {
  expect(interpretTuff("let mut x = 5U8; x = 3; x")).toEqual({ ok: true, value: 3 });
  expect(interpretTuff("let mut x = 5U8; x = 3I8; x")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 17 } });
});

test("interpretTuff accepts the lowest value of a signed type written with a minus sign", () => {
  expect(interpretTuff("-128I8")).toEqual({ ok: true, value: -128 });
});
