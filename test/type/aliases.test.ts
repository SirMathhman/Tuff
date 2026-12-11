import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test('executeTuff("type MyAlias = I32; let temp = 100; temp is I32 && temp is MyAlias") => 1 (the spec case: an alias in an is check)', () => {
  expect(
    executeTuff("type MyAlias = I32; let temp = 100; temp is I32 && temp is MyAlias")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("type MyAlias = I32; let temp : MyAlias = 100; temp is I32 && temp is MyAlias") => 1 (the spec case: an alias in an annotation)', () => {
  expect(
    executeTuff("type MyAlias = I32; let temp : MyAlias = 100; temp is I32 && temp is MyAlias")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("type A = I32; type A = Bool; 1") => Err (a type alias name is declared once per program)', () => {
  const result = executeTuff("type A = I32; type A = Bool; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("type A = B; type B = A; 1") => Err (a chain of type aliases cannot cycle back on itself)', () => {
  const result = executeTuff("type A = B; type B = A; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("type A = B; type B = C; type C = D; type D = I32; let x : A = 5; x") => 5 (an alias chain resolves to its final target)', () => {
  expect(
    executeTuff(
      "type A = B; type B = C; type C = D; type D = I32; let x : A = 5; x"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("type A = A; 1") => Err (a self-referential alias cannot cycle)', () => {
  const result = executeTuff("type A = A; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("type F = (I32) => I32; type G = (F) => I32; 1") => Err (an alias expanding to a function type inside a function type)', () => {
  const result = executeTuff(
    "type F = (I32) => I32; type G = (F) => I32; 1"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("fn f() => { type A = I32; 1 }; let t : A = 5; t") => 5 (an alias declared in a block is program-wide)', () => {
  expect(
    executeTuff("fn f() => { type A = I32; 1 }; let t : A = 5; t")
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("let t : A = 5; type A = I32; t") => 5 (alias names hoist before their declaration)', () => {
  expect(
    executeTuff("let t : A = 5; type A = I32; t")
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("type P = Point; struct Point { mut x : I32 } let mut p : P = Point { x : 1 }; p.x = 2; p.x") => 2 (an alias to a struct keeps mut-field assignment)', () => {
  expect(
    executeTuff(
      "type P = Point; struct Point { mut x : I32 } let mut p : P = Point { x : 1 }; p.x = 2; p.x"
    )
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("type A = I32; A { x : 1 }") => Err (an alias name is not a struct constructor)', () => {
  const result = executeTuff("type A = I32; A { x : 1 }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
