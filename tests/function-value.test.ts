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

test("an array of functions annotated with a function type holds each function and gives one back", () => {
  expect(interpretTuff(`${ADD} let arr : [(I32, I32) => I32; 2] = [add, add]; let g : (I32, I32) => I32 = arr[1]; g(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("an array literal of functions with no annotation infers the function type of its elements", () => {
  expect(interpretTuff(`${ADD} let arr = [add, add]; let g : (I32, I32) => I32 = arr[0]; g(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("an element of a let mut array of functions may be assigned another function of the same type", () => {
  expect(interpretTuff(`${ADD} ${SUB} let mut arr : [(I32, I32) => I32; 2] = [add, add]; arr[0] = sub; let g : (I32, I32) => I32 = arr[0]; g(3, 4)`)).toEqual({ ok: true, value: -1 });
});

test("an array of functions is passed as a parameter and its element is returned", () => {
  expect(interpretTuff(`${ADD} let arr : [(I32, I32) => I32; 2] = [add, add]; fn first(a : [(I32, I32) => I32; 2]) : (I32, I32) => I32 => a[0]; let g : (I32, I32) => I32 = first(arr); g(3, 4)`)).toEqual({ ok: true, value: 7 });
});

test("an array of functions whose element type differs from the annotation is rejected", () => {
  const result = interpretTuff(`${ADD} let arr : [(I32) => I32; 1] = [add]; 0`);
  expect(result.ok).toBe(false);
});

test("an array literal mixing functions of different types is rejected", () => {
  const result = interpretTuff(`${ADD} fn neg(n : I32) : I32 => 0 - n; let arr = [add, neg]; 0`);
  expect(result.ok).toBe(false);
});

test("a function-typed struct field may be reassigned another function of the same type", () => {
  expect(interpretTuff(`${ADD} ${SUB} struct Holder { mut f : (I32, I32) => I32 } let mut h = Holder { f : add }; h.f = sub; let g : (I32, I32) => I32 = h.f; g(3, 4)`)).toEqual({ ok: true, value: -1 });
});

test("a function written as an expression is held by a let and called through it", () => {
  expect(interpretTuff("let func : (I32, I32) => I32 = fn add(first : I32, second : I32) : I32 => first + second; func(3, 4)")).toEqual({ ok: true, value: 7 });
});

test("an anonymous function written as an expression is held by a let", () => {
  expect(interpretTuff("let f : (I32, I32) => I32 = fn(first : I32, second : I32) : I32 => first + second; f(3, 4)")).toEqual({ ok: true, value: 7 });
});

test("the name of a function written as an expression is not declared outside its body", () => {
  const result = interpretTuff("let f : (I32, I32) => I32 = fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)");
  expect(result.ok).toBe(false);
});

test("a function written as an expression may call itself by its name", () => {
  expect(interpretTuff("let fact : (I32) => I32 = fn f(n : I32) : I32 => if (n <= 1) 1 else n * f(n - 1); fact(5)")).toEqual({ ok: true, value: 120 });
});

test("an anonymous function written as an expression may be passed as an argument", () => {
  expect(interpretTuff("fn apply(f : (I32) => I32, n : I32) : I32 => f(n); apply(fn(x : I32) : I32 => x + 1, 3)")).toEqual({ ok: true, value: 4 });
});

test("a recursive function expression without a declared result type is rejected", () => {
  const result = interpretTuff("let fact : (I32) => I32 = fn f(n : I32) => if (n <= 1) 1 else n * f(n - 1); fact(5)");
  expect(result.ok).toBe(false);
});

test("a function written as an expression is rejected as the result of an if", () => {
  const result = interpretTuff("let f : (I32) => I32 = if (true) fn(x : I32) : I32 => x else fn(x : I32) : I32 => x + 1; f(1)");
  expect(result.ok).toBe(false);
});
