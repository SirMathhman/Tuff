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
  expect(interpretTuff("let func : (I32, I32) => I32 = (first : I32, second : I32) : I32 => first + second; func(3, 4)")).toEqual({ ok: true, value: 7 });
});

test("an anonymous function written as an expression is held by a let", () => {
  expect(interpretTuff("let f : (I32, I32) => I32 = (first : I32, second : I32) : I32 => first + second; f(3, 4)")).toEqual({ ok: true, value: 7 });
});

test("an anonymous function written as an expression may be passed as an argument", () => {
  expect(interpretTuff("fn apply(f : (I32) => I32, n : I32) : I32 => f(n); apply((x : I32) : I32 => x + 1, 3)")).toEqual({ ok: true, value: 4 });
});

test("a function written as an expression may omit its result type, which is then inferred", () => {
  expect(interpretTuff("let f : (I32) => I32 = (n : I32) => n + 1; f(7)")).toEqual({ ok: true, value: 8 });
});

test("a function written as an expression is rejected as the result of an if", () => {
  const result = interpretTuff("let f : (I32) => I32 = if (true) (x : I32) : I32 => x else (x : I32) : I32 => x + 1; f(1)");
  expect(result.ok).toBe(false);
});

test("a function value whose body is a plain number fits its declared result type", () => {
  expect(interpretTuff("let f : () => I32 = () => 5; f()")).toEqual({ ok: true, value: 5 });
  expect(interpretTuff("let f : (I32) => I32 = (x : I32) => 5; f(1)")).toEqual({ ok: true, value: 5 });
});

test("a function value whose body is a plain number of the wrong type is rejected", () => {
  const result = interpretTuff("let f : () => Bool = () => 5; f()");
  expect(result.ok).toBe(false);
});

test("the fn keyword is rejected where a function is written as a value, with the parenthesized form as the fix", () => {
  const result = interpretTuff("let f : (I32) => I32 = fn(x : I32) : I32 => x; f(1)");
  expect(JSON.stringify(result)).toContain("a function value is written without it");
  expect(JSON.stringify(result)).toContain("(first : I32, second : I32) : I32 => first + second");
});

test("a function written as a value names the function, not fn, in its parse errors", () => {
  const result = interpretTuff("let f : (I32) => I32 = (x : I32 => x; f(1)");
  expect(JSON.stringify(result)).toContain('of \\"the function\\"');
  expect(JSON.stringify(result)).not.toContain("such as fn");
});

test("a function that returns a function may be called in a chain", () => {
  expect(interpretTuff("fn adder(x : I32) => (y : I32) : I32 => x + y; adder(1)(2)")).toEqual({ ok: true, value: 3 });
});

test("each function returned by a call keeps the arguments of that call", () => {
  expect(interpretTuff("fn adder(x : I32) => (y : I32) : I32 => x + y; let a = adder(1); let b = adder(10); a(2) + b(2)")).toEqual({ ok: true, value: 15 });
});

test("a declared function result may be called in a chain", () => {
  expect(interpretTuff("fn adder(x : I32) : (I32) => I32 => (y : I32) : I32 => x + y; adder(1)(2)")).toEqual({ ok: true, value: 3 });
});

test("calls may be chained more than one level deep", () => {
  expect(interpretTuff("fn adder(x : I32) => (y : I32) => (z : I32) : I32 => x + y + z; adder(1)(2)(3)")).toEqual({ ok: true, value: 6 });
});

test("calling a call that returns a number rather than a function is rejected", () => {
  const result = interpretTuff("fn f(x : I32) : I32 => x; f(1)(2)");
  expect(result.ok).toBe(false);
});

test("the error for calling a call that returns a number names no hidden binding", () => {
  const result = interpretTuff("fn f(x : I32) : I32 => x; f(1)(2)");
  expect(JSON.stringify(result)).toContain("which is not a function");
  expect(JSON.stringify(result)).not.toContain("()");
});

test("the error for giving a chained call the wrong number of arguments names no hidden binding", () => {
  const result = interpretTuff("fn adder(x : I32) => (y : I32) : I32 => x + y; adder(1)(2, 3)");
  expect(JSON.stringify(result)).toContain("the function being called");
  expect(JSON.stringify(result)).not.toContain("()");
});

test("a named function with a plain-number body is passed to a parameter of a declared function type", () => {
  expect(interpretTuff("fn g() => 5; fn call0(f : () => I32) : I32 => f(); call0(g)")).toEqual({ ok: true, value: 5 });
});

test("a named function with a plain-number body is held by a let of a declared function type", () => {
  expect(interpretTuff("fn g() => 5; let f : () => I32 = g; f()")).toEqual({ ok: true, value: 5 });
});

test("a named function whose plain-number body is outside the declared result type is rejected", () => {
  const result = interpretTuff("fn g() => 300; let f : () => U8 = g; f()");
  expect(result.ok).toBe(false);
});

test("a named function with a boolean body is rejected where a function returning a number is declared", () => {
  expect(interpretTuff("fn g() => true; fn call0(f : () => I32) : I32 => f(); call0(g)").ok).toBe(false);
});

test("a named function with a number body is rejected where a function returning a boolean is declared", () => {
  expect(interpretTuff("fn g() => 5; fn call0(f : () => Bool) : Bool => f(); call0(g)").ok).toBe(false);
});

test("a named function whose negative literal body is outside the declared result type is rejected", () => {
  expect(interpretTuff("fn g() => -1; let f : () => U8 = g; f()").ok).toBe(false);
});

test("a named function whose literal body is outside the declared result type is rejected when passed as a parameter", () => {
  expect(interpretTuff("fn g() => 300; fn call0(f : () => U8) : U8 => f(); call0(g)").ok).toBe(false);
});
