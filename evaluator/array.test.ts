import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff reads the elements of an annotated array", () => {
  expect(interpretTuff("let array : [I32; 3] = [1, 2, 3]; array[0] + array[1] + array[2]")).toEqual({ ok: true, value: 6 });
});

test("interpretTuff infers the element type of an array without an annotation", () => {
  expect(interpretTuff("let a = [1U8, 2U8]; a[1]")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("let a = [1, 2, 3]; a[2]")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff rejects a literal index outside the array before the program runs", () => {
  expect(interpretTuff("let a : [I32; 3] = [1, 2, 3]; a[3]")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff rejects an index outside the array when it is computed at run time", () => {
  expect(interpretTuff("let a = [1, 2, 3]; let i = 3; a[i]")).toMatchObject({ ok: false, error: { kind: "out-of-bounds" } });
});

test("interpretTuff rejects an array whose length differs from its annotation", () => {
  expect(interpretTuff("let a : [I32; 3] = [1, 2]; 1")).toMatchObject({ ok: false, error: { kind: "invalid-source", position: 0 } });
});

test("interpretTuff rejects an element that its annotated element type cannot hold", () => {
  expect(interpretTuff("let a : [U8; 2] = [1, 300];")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff assigns an element of a let mut array", () => {
  expect(interpretTuff("let mut a : [I32; 3] = [1, 2, 3]; a[0] = 5; a[0] + a[1]")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff rejects assignment to an element of an immutable array", () => {
  expect(interpretTuff("let a : [I32; 3] = [1, 2, 3]; a[0] = 5; a[0]")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff copies an array when a let names another array", () => {
  expect(interpretTuff("let a = [1, 2]; let b = a; b[0]")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff reads the elements of a Bool array", () => {
  expect(interpretTuff("let b : [Bool; 2] = [true, false]; b[1]")).toEqual({ ok: true, value: 0 });
});

test("interpretTuff rejects an array used as a single value", () => {
  expect(interpretTuff("let a = [1, 2]; a")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
  expect(interpretTuff("[1, 2]")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff rejects an array literal with no elements or with mixed kinds", () => {
  expect(interpretTuff("let a = []; 1")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
  expect(interpretTuff("let a = [1, true]; 1")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff rejects an element assignment whose computed index is outside the array", () => {
  expect(interpretTuff("let mut a = [1, 2]; let i = 2; a[i] = 5; a[0]")).toMatchObject({ ok: false, error: { kind: "out-of-bounds" } });
});

test("interpretTuff rejects a boolean assigned to an element of a number array", () => {
  expect(interpretTuff("let mut a = [1, 2]; a[0] = true; a[0]")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff stops an element assignment inside a loop that runs past the budget", () => {
  expect(interpretTuff("let mut a = [1, 2]; let mut i = 0; while (i < 1000000000) { a[0] = 1; i += 1; } a[0]")).toMatchObject({ ok: false });
});
