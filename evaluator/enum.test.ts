import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff compares two equal enum variants as equal", () => {
  expect(interpretTuff("enum Color { Red, Blue } Color::Red == Color::Red")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff compares two different variants with == and !=", () => {
  expect(interpretTuff("enum Color { Red, Blue } Color::Red == Color::Blue")).toEqual({ ok: true, value: 0 });
  expect(interpretTuff("enum Color { Red, Blue } Color::Red != Color::Blue")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff stores an enum value in a let and passes it to a function that returns one", () => {
  const source = "enum Color { Red, Blue } fn other(c : Color) : Color => if (c == Color::Red) Color::Blue else Color::Red; let c : Color = Color::Red; other(c) == Color::Blue";
  expect(interpretTuff(source)).toEqual({ ok: true, value: 1 });
});

test("interpretTuff stores an enum value in a struct field and reads it back", () => {
  const source = "enum Color { Red, Blue } struct Pen { ink : Color } let p : Pen = Pen { ink : Color::Blue }; p.ink == Color::Blue";
  expect(interpretTuff(source)).toEqual({ ok: true, value: 1 });
});

test("interpretTuff selects the case of an enum variant", () => {
  expect(interpretTuff("enum Color { Red, Blue } match (Color::Blue) { case Color::Red => 1; case Color::Blue => 2; }")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff accepts a _ case for the variants that no case names", () => {
  expect(interpretTuff("enum Color { Red, Blue } match (Color::Red) { case Color::Blue => 2; case _ => 3; }")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff reports a comparison of variants of two different enums", () => {
  const result = interpretTuff("enum A { X } enum B { Y } A::X == B::Y");
  expect(result.ok).toBe(false);
});

test("interpretTuff reports a match over an enum that leaves a variant without a case", () => {
  const result = interpretTuff("enum Color { Red, Blue } match (Color::Red) { case Color::Red => 1; }");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("Blue");
});

test("interpretTuff reports an ordering comparison of enum variants", () => {
  const result = interpretTuff("enum Color { Red, Blue } Color::Red < Color::Blue");
  expect(result.ok).toBe(false);
});

test("interpretTuff reports a variant that the enum does not declare", () => {
  const result = interpretTuff("enum Color { Red } Color::Blue == Color::Red");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("Blue");
});

test("interpretTuff reports an enum declaration that lists a variant twice", () => {
  const result = interpretTuff("enum Color { Red, Red } 1");
  expect(result.ok).toBe(false);
});

test("interpretTuff reports a program whose final value is an enum variant", () => {
  const result = interpretTuff("enum Color { Red } Color::Red");
  expect(result.ok).toBe(false);
});

test("interpretTuff assigns a whole enum value to a let mut name and through a mutable reference", () => {
  expect(interpretTuff("enum Color { Red, Blue } let mut c = Color::Red; c = Color::Blue; c == Color::Blue")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("enum Color { Red, Blue } let mut c = Color::Red; let r = &mut c; *r = Color::Blue; c == Color::Blue")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff reports an array of enum values", () => {
  const result = interpretTuff("enum Color { Red } let a : [Color; 1] = [Color::Red]; 1");
  expect(result.ok).toBe(false);
});

test("interpretTuff reports an enum value assigned to a shadowing enum of the same name", () => {
  const result = interpretTuff("enum C { A, B } let v : C = C::A; { enum C { X, Y } let mut w : C = C::X; w = v; 1 }");
  expect(result.ok).toBe(false);
});
