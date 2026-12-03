import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff reads the fields of a struct", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x + pt.y")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff accepts the fields of a literal in any order", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { y : 4, x : 3 }; pt.x - pt.y")).toEqual({ ok: true, value: -1 });
});

test("interpretTuff rejects a struct literal that leaves out a field", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3 }; pt.x")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff rejects a struct literal that gives a field twice", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, x : 4, y : 1 }; pt.x")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff rejects a struct literal that gives a field the struct does not declare", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4, z : 5 }; pt.x")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff assigns a field of a let mut struct whose field is mut", () => {
  expect(interpretTuff("struct Point { mut x : I32, y : I32 } let mut pt : Point = Point { x : 3, y : 4 }; pt.x = 10; pt.x + pt.y")).toEqual({
    ok: true,
    value: 14,
  });
});

test("interpretTuff rejects a field assignment to a struct that is not let mut", () => {
  expect(interpretTuff("struct Point { mut x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x = 10; pt.x")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff rejects a field assignment to a field that is not mut", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let mut pt : Point = Point { x : 3, y : 4 }; pt.x = 10; pt.x")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff reads an element of an array field", () => {
  expect(interpretTuff("struct Holder { arr : [I32; 2] } let h : Holder = Holder { arr : [4, 5] }; h.arr[1]")).toEqual({ ok: true, value: 5 });
});

test("interpretTuff reads a field of a struct field", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } struct Line { a : Point, b : Point } let l : Line = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; l.b.y")).toEqual({
    ok: true,
    value: 4,
  });
});

test("interpretTuff declares a struct in a block, where its name is visible only inside the block", () => {
  expect(interpretTuff("let r = { struct P { x : I32 } let p : P = P { x : 2 }; p.x }; r")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("{ struct P { x : I32 } } let p : P = P { x : 2 }; 1")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});

test("interpretTuff rejects a value annotated with a different struct", () => {
  expect(interpretTuff("struct A { x : I32 } struct B { x : I32 } let b : B = A { x : 1 }; 0")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff rejects a struct used as a single value", () => {
  expect(interpretTuff("struct Point { x : I32 } let pt : Point = Point { x : 1 }; pt + 1")).toMatchObject({
    ok: false,
    error: { kind: "invalid-source" },
  });
});

test("interpretTuff assigns a field of a struct field when every field on the way is mut", () => {
  expect(
    interpretTuff("struct Point { mut x : I32 } struct Line { mut a : Point } let mut l : Line = Line { a : Point { x : 1 } }; l.a.x = 5; l.a.x"),
  ).toEqual({ ok: true, value: 5 });
});

test("interpretTuff assigns an element of an array field that is mut", () => {
  expect(interpretTuff("struct Holder { mut arr : [I32; 2] } let mut h : Holder = Holder { arr : [1, 2] }; h.arr[0] = 7; h.arr[0] + h.arr[1]")).toEqual({
    ok: true,
    value: 9,
  });
});

test("interpretTuff accepts a struct with no fields and a literal with no fields", () => {
  expect(interpretTuff("struct E { } let e : E = E { }; 0")).toEqual({ ok: true, value: 0 });
});

test("interpretTuff rejects a struct literal that leaves out a field of a struct that has fields", () => {
  expect(interpretTuff("struct P { x : I32 } let p : P = P { }; 0")).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
});
