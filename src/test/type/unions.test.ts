import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100; }; temp is Some<I32>") => 1 (the spec case: a generic alias to a union, a let annotated with the instantiated union, and an is-check against one member)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100; }; temp is Some<I32>"
    )
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("let x : I32 | Str = 5; x") => 5 (a let annotation\'s union is satisfied by a value matching any one member)', () => {
  expect(executeTuff("let x : I32 | Str = 5; x")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("let x : I32 | Str = true; x") => Err (a value satisfying no union member is a defect)', () => {
  const result = executeTuff("let x : I32 | Str = true; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("fn f(x : I32 | Bool) : Bool => x is Bool; f(true)") => 1 (a fn parameter\'s union admits a value of either member)', () => {
  expect(
    executeTuff("fn f(x : I32 | Bool) : Bool => x is Bool; f(true)")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("fn f() : I32 | Str => 5; f()") => 5 (a fn return\'s union admits a body satisfying either member)', () => {
  expect(executeTuff("fn f() : I32 | Str => 5; f()")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("struct P { v : I32 | Str } let p = P { v : 5 }; p.v") => 5 (a struct field\'s union admits an initializer satisfying either member)', () => {
  expect(
    executeTuff("struct P { v : I32 | Str } let p = P { v : 5 }; p.v")
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("struct A { x : I32 } struct B { y : I32 } let a = A { x : 1 }; a is A | B") => Err (an is-check\'s target rejects a union: is decides by a single type form)', () => {
  const result = executeTuff(
    "struct A { x : I32 } struct B { y : I32 } let a = A { x : 1 }; a is A | B"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Box<T> { v : T } let x : Box<I32> | Str = Box<I32> { v : 5 }; x.v") => 5 (a union member carries its own type arguments, scanned per member)', () => {
  expect(
    executeTuff("struct Box<T> { v : T } let x : Box<I32> | Str = Box<I32> { v : 5 }; x.v")
  ).toEqual({ isOk: true, value: 5 });
});