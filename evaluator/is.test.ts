import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("a number is a number type that its value fits", () => {
  expect(interpretTuff("let x = 1; x is I32")).toEqual({ ok: true, value: 1 });
});

test("a number is not a number type that its value lies outside", () => {
  expect(interpretTuff("let x = 300; x is U8")).toEqual({ ok: true, value: 0 });
});
