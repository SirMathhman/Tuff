import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff calls a function with two parameters", () => {
  expect(interpretTuff("fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff lets a function call itself", () => {
  expect(interpretTuff("fn fact(n : I32) : I32 => if (n <= 1) 1 else n * fact(n - 1); fact(5)")).toEqual({ ok: true, value: 120 });
});

test("interpretTuff lets a function read the current value of a name declared in an enclosing block", () => {
  expect(interpretTuff("let mut base = 10; fn plus(x : I32) : I32 => x + base; base = 20; plus(1)")).toEqual({ ok: true, value: 21 });
});

test("interpretTuff reads through a reference parameter", () => {
  expect(interpretTuff("let mut x = 5; fn read(r : &I32) : I32 => *r; read(&x)")).toEqual({ ok: true, value: 5 });
});

test("interpretTuff returns a reference that a let binds and reads through", () => {
  expect(interpretTuff("let mut x = 5; fn pick(r : &I32) : &I32 => r; let p = pick(&x); *p")).toEqual({ ok: true, value: 5 });
});

test("interpretTuff passes a struct to a function and returns an array from one", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } fn sum(p : Point) : I32 => p.x + p.y; let pt : Point = Point { x : 3, y : 4 }; sum(pt)")).toEqual({ ok: true, value: 7 });
  expect(interpretTuff("fn make() : [I32; 2] => [1, 2]; let a : [I32; 2] = make(); a[1]")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff reports a call with the wrong number of arguments", () => {
  const result = interpretTuff("fn one(a : I32) : I32 => a; one(1, 2)");
  expect(result.ok).toBe(false);
});

test("interpretTuff stops calls that together exceed the work budget", () => {
  const result = interpretTuff("fn f(n : I32) : I32 => if (n <= 1) 1 else f(n - 1) + f(n - 1); f(60)");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("budget");
});

test("interpretTuff stops a call that nests too deeply", () => {
  const result = interpretTuff("fn forever(n : I32) : I32 => forever(n); forever(1)");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("nests more than");
});

test("a function without a result type takes the type of its body", () => {
  expect(interpretTuff("fn get() => 1; this.get()")).toEqual({ ok: true, value: 1 });
});

test("a function without a result type is called with its parameters", () => {
  expect(interpretTuff("fn double(n : I32) => n + n; double(4)")).toEqual({ ok: true, value: 8 });
});

test("a function without a result type may not call itself, since its type is not known yet", () => {
  const result = interpretTuff("fn f(n : I32) => f(n); f(1)");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("a function without a result type that calls itself is rejected even when an enclosing block declares a function of the same name", () => {
  const result = interpretTuff("fn f() : I32 => 1; { fn f() => f(); f() }");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("a recursive call in a function without a result type says the result type is not declared", () => {
  const result = interpretTuff("fn f(n : I32) => f(n); f(1)");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("result type is not declared");
});

test("a function without a result type cannot return a reference parameter", () => {
  const result = interpretTuff("fn pick(r : &I32) => r; 1");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});
