import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

const ADD = "fn add(first : I32, second : I32) : I32 => first + second;";
const SUB = "fn sub(first : I32, second : I32) : I32 => first - second;";

test("a let annotated with a function type holds a function name and calls it", () => {
  expect(interpretTuff(`${ADD} let func : (I32, I32) => I32 = add; func(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("a let without an annotation takes the function type of the function it holds", () => {
  expect(interpretTuff(`${ADD} let func = add; func(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("a let mut function binding may be assigned another function of the same type", () => {
  expect(interpretTuff(`${ADD} ${SUB} let mut func : (I32, I32) => I32 = add; func = sub; func(3, 4)`)).toEqual({ ok: true, value: -1 });
});

test("a function value is passed as a parameter and called inside the function", () => {
  expect(interpretTuff(`${ADD} fn apply(f : (I32, I32) => I32, a : I32, b : I32) : I32 => f(a, b); apply(add, 3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("a function returns a function value that a let holds", () => {
  expect(interpretTuff(`${ADD} fn pick() : (I32, I32) => I32 => add; let g : (I32, I32) => I32 = pick(); g(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("a struct field holds a function value that is read back into a let", () => {
  expect(interpretTuff(`${ADD} struct Holder { f : (I32, I32) => I32 } let h : Holder = Holder { f : add }; let g : (I32, I32) => I32 = h.f; g(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("a function value whose type differs from the annotation is rejected", () => {
  const result = interpretTuff(`${ADD} let func : (I32) => I32 = add; func(3)`);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("a function name used as a number is rejected", () => {
  const result = interpretTuff(`${ADD} add + 1`);
  expect(result.ok).toBe(false);
});

test("a function type cannot be a reference", () => {
  const result = interpretTuff(`${ADD} fn apply(f : &(I32, I32) => I32) : I32 => 0; 0`);
  expect(result.ok).toBe(false);
});

test("a struct field given a call's function value holds it", () => {
  expect(interpretTuff(`${ADD} fn make() : (I32, I32) => I32 => add; struct Holder { f : (I32, I32) => I32 } let h : Holder = Holder { f : make() }; let g : (I32, I32) => I32 = h.f; g(3, 4)`)).toEqual({ ok: true, value: 7 });
});
