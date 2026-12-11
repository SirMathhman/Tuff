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
test('executeTuff("struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt<I32> = Some<I32> { value : 5 }; x.value") => 5 (a generic alias resolves to its target with the use\'s type arguments substituted)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt<I32> = Some<I32> { value : 5 }; x.value"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("type Id<T> = T; let x : Id<I32> = 5; x") => 5 (a generic alias whose target is its own type parameter resolves to the argument)', () => {
  expect(executeTuff("type Id<T> = T; let x : Id<I32> = 5; x")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("struct Box<T> { value : T } type A<T> = Box<T>; type B<T> = A<T>; let x : B<I32> = Box<I32> { value : 3 }; x.value") => 3 (a chain of generic aliases resolves per hop, each substituting the arguments)', () => {
  expect(
    executeTuff(
      "struct Box<T> { value : T } type A<T> = Box<T>; type B<T> = A<T>; let x : B<I32> = Box<I32> { value : 3 }; x.value"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt = Some<I32> { value : 1 }; x.value") => Err (a generic alias used without type arguments cannot resolve its parameter)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt = Some<I32> { value : 1 }; x.value"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt<I32, I32> = Some<I32> { value : 1 }; x.value") => Err (a generic alias use supplies one type argument per declared parameter)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt<I32, I32> = Some<I32> { value : 1 }; x.value"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("type A = I32; let x : A<I32> = 5; x") => Err (an alias that declares no type parameters takes no type arguments)', () => {
  const result = executeTuff("type A = I32; let x : A<I32> = 5; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt<I32> = Some<I32> { value : 1 }; x is Opt<I32>") => 1 (an is-check target resolves through a generic alias to the instantiated struct)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } type Opt<T> = Some<T>; let x : Opt<I32> = Some<I32> { value : 1 }; x is Opt<I32>"
    )
  ).toEqual({ isOk: true, value: 1 });
});
