import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("an alias is another name for its target type, so a value tests as both", () => {
  expect(interpretTuff("type Foo = I32; let x : Foo = 1; x is I32 && x is Foo")).toEqual({ ok: true, value: 1 });
});

test("an alias of a struct names the struct in a declaration and a struct literal", () => {
  expect(interpretTuff("struct Point { x : I32 } type P = Point; let p : P = P { x : 3 }; p.x")).toEqual({ ok: true, value: 3 });
});

test("an alias of an array type gives the array's length", () => {
  expect(interpretTuff("type Row = [I32; 3]; let r : Row = [1, 2, 3]; r[1]")).toEqual({ ok: true, value: 2 });
});

test("an alias of an enum names the enum in a variant", () => {
  expect(interpretTuff("enum Color { Red, Blue } type C = Color; let c : C = C::Red; c == Color::Red")).toEqual({ ok: true, value: 1 });
});

test("an alias is visible only in the block that declares it", () => {
  expect(interpretTuff("type Foo = Bool; { type Foo = I32; let x : Foo = 1; } let y : Foo = true; y is Bool")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("{ type Foo = I32; } let x : Foo = 1; x").ok).toBe(false);
});

test("an alias may not share its name with another declaration in its block", () => {
  const result = interpretTuff("type Foo = I32; let Foo = 1; Foo");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain("already declared");
  }
});

test("an array alias may not be the element type of an array", () => {
  const result = interpretTuff("type Row = [I32; 2]; let x : [Row; 3] = [1, 2, 3]; 1");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain("cannot be the element type");
  }
});

test("an alias of an enum names the enum in a match pattern", () => {
  expect(interpretTuff("enum Color { Red, Blue } type C = Color; match (Color::Blue) { case C::Red => 1; case C::Blue => 2; }")).toEqual({ ok: true, value: 2 });
});

test("an alias of a number type gives a struct field its type", () => {
  expect(interpretTuff("type N = I32; struct P { x : N } let p : P = P { x : 1 }; p.x")).toEqual({ ok: true, value: 1 });
});

test("a struct declared in an inner block hides an alias of the same name", () => {
  expect(interpretTuff("type T = I32; { struct T { x : I32 } let p : T = T { x : 1 }; p.x }")).toEqual({ ok: true, value: 1 });
});

test("a let declared in an inner block hides an alias of the same name", () => {
  expect(interpretTuff("type T = I32; { let T = 3; T }")).toEqual({ ok: true, value: 3 });
});
