import { test, expect } from "bun:test";

import { compileTuff, executeTuff } from "../../index.ts";

test('executeTuff("struct P { x : I32 } fn f(p : P) : I32 => p.x; f(P { x : 5 })") => 5 (a struct-typed parameter\'s annotation passes the lint gate and the field read passes through)', () => {
  expect(
    executeTuff("struct P { x : I32 } fn f(p : P) : I32 => p.x; f(P { x : 5 })")
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("struct Box<T> { value : T } fn get(b : Box) : I32 => b.value; let b = Box<I32> { value : 9 }; get(b)") => 9 (a bare generic struct parameter instantiates its unknown-parameter annotation and the field read passes through)', () => {
  expect(
    executeTuff(
      "struct Box<T> { value : T } fn get(b : Box) : I32 => b.value; let b = Box<I32> { value : 9 }; get(b)"
    )
  ).toEqual({ isOk: true, value: 9 });
});
test('executeTuff("fn f(a : [I32; 3]) : I32 => a[0] + a[1] + a[2]; f([1, 2, 3])") => 6 (an array-typed parameter\'s annotation maps to a plain array type and the reads pass through)', () => {
  expect(
    executeTuff("fn f(a : [I32; 3]) : I32 => a[0] + a[1] + a[2]; f([1, 2, 3])")
  ).toEqual({ isOk: true, value: 6 });
});
test('compileTuff("struct P { x : I32 } fn f(p : P) : I32 => p.x; f(P { x : 5 })") emits the struct interface and the annotated parameter (the scan collects the declaration at its statement position and the mapping names its interface)', () => {
  const compiled = compileTuff(
    "struct P { x : I32 } fn f(p : P) : I32 => p.x; f(P { x : 5 })"
  );
  expect(compiled.isOk).toBe(true);
  if (!compiled.isOk) return;
  expect(compiled.value).toContain("interface P { $struct: string, x: number }");
  expect(compiled.value).toContain("function f(p: P)");
});
test('compileTuff("fn sum3(ptr : *[I32; 3]) => ptr[0] + ptr[1] + ptr[2]; let array = [1, 2, 3]; sum3(&array)") emits the box interface and the mapped reference annotation (a reference parameter maps to the shared box interface)', () => {
  const compiled = compileTuff(
    "fn sum3(ptr : *[I32; 3]) => ptr[0] + ptr[1] + ptr[2]; let array = [1, 2, 3]; sum3(&array)"
  );
  expect(compiled.isOk).toBe(true);
  if (!compiled.isOk) return;
  expect(compiled.value).toContain("interface $TuffRef<T> { value: T }");
  expect(compiled.value).toContain("function sum3(ptr: $TuffRef<number[]>)");
});
test('compileTuff("fn apply(cb : ([I32; 2], *I32) => I32) : I32 => 0; 0") emits named fn-type parameters (an array or reference parameter type opens with an identifier TypeScript would read as a parameter name)', () => {
  const compiled = compileTuff(
    "fn apply(cb : ([I32; 2], *I32) => I32) : I32 => 0; 0"
  );
  expect(compiled.isOk).toBe(true);
  if (!compiled.isOk) return;
  expect(compiled.value).toContain(
    "(p0: number[], p1: $TuffRef<number>) => number"
  );
});