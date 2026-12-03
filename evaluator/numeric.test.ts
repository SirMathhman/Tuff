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

test("interpretTuff gives an annotated let its declared type", () => {
  expect(interpretTuff("let x : U8 = 100U8; x")).toEqual({ ok: true, value: 100 });
});

test("interpretTuff gives a plain integer the annotated type", () => {
  expect(interpretTuff("let x : U8 = 100; x + 255")).toMatchObject({ ok: false, error: { kind: "overflow" } });
  expect(interpretTuff("let x : I8 = -128; x")).toEqual({ ok: true, value: -128 });
});

test("interpretTuff rejects a plain integer outside the annotated type's range", () => {
  expect(interpretTuff("let x : U8 = 300; x")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 0 } });
});

test("interpretTuff converts a non-literal Int to the annotated type at run time", () => {
  expect(interpretTuff("let x : U8 = 1 - 1 + 255; x")).toEqual({ ok: true, value: 255 });
  expect(interpretTuff("let x : U8 = 1 - 1 + 256; x")).toMatchObject({ ok: false, error: { kind: "overflow" } });
});

test("interpretTuff widens a value into a wider annotated type", () => {
  expect(interpretTuff("let x : U16 = 100U8; x")).toEqual({ ok: true, value: 100 });
});

test("interpretTuff rejects a value whose type the annotation does not hold", () => {
  expect(interpretTuff("let x : U8 = 1I8; x")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 0 } });
  expect(interpretTuff("let x : U8 = true; x")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 0 } });
});

test("interpretTuff gives a Bool annotation to a boolean value", () => {
  expect(interpretTuff("let b : Bool = true; b")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let b : Bool = 1; b")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff rejects an annotation that is not a type", () => {
  expect(interpretTuff("let x : Foo = 1; x")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 8 } });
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
