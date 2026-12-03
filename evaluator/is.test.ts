import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("a number is a number type that its value fits", () => {
  expect(interpretTuff("let x = 1; x is I32")).toEqual({ ok: true, value: 1 });
});

test("a number is not a number type that its value lies outside", () => {
  expect(interpretTuff("let x = 300; x is U8")).toEqual({ ok: true, value: 0 });
});

test("is rejects an enum value as its operand", () => {
  const result = interpretTuff("enum Color { Red } Color::Red is I32");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain("enum value");
  }
});

test("is rejects a type name that is not a number type or Bool", () => {
  const result = interpretTuff("let x = 1; x is Foo");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain('"Foo" after "is"');
  }
});

test("is rejects a missing type name", () => {
  const result = interpretTuff("let x = 1; x is");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain('Expected a type name after "is"');
  }
});

test("is does not chain with a comparison", () => {
  const result = interpretTuff("let x = 1; x is I32 == 1");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("a record is a function name's record when the function returned it", () => {
  expect(interpretTuff("fn Wrapper() => this; let instance = Wrapper(); instance is Wrapper")).toEqual({ ok: true, value: 1 });
});

test("a record is not the record of a different function", () => {
  expect(interpretTuff("fn Wrapper() => this; fn Other() => this; let instance = Wrapper(); instance is Other")).toEqual({ ok: true, value: 0 });
});

test("a number is not a function's record", () => {
  expect(interpretTuff("fn Wrapper() => this; let x = 1; x is Wrapper")).toEqual({ ok: true, value: 0 });
});

test("a record matches a struct whose fields have the same names and types", () => {
  expect(interpretTuff("struct P { x : I32 } fn Wrapper() => { let x : I32 = 1; this }; let r = Wrapper(); r is P")).toEqual({ ok: true, value: 1 });
});

test("a record does not match a struct whose field types differ", () => {
  expect(interpretTuff("struct P { x : I32 } fn Wrapper() => { let x = 1; this }; let r = Wrapper(); r is P")).toEqual({ ok: true, value: 0 });
});

test("is rejects an array as its operand", () => {
  const result = interpretTuff("let a = [1, 2]; a is I32");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("a record's enum field matches a struct's field only when both name the same enum declaration", () => {
  expect(interpretTuff("enum Color { Red, Blue } struct Pair { c : Color } fn make() => { enum Color { Red, Blue } let c : Color = Color::Red; this }; make() is Pair")).toEqual({ ok: true, value: 0 });
});
