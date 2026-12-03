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
