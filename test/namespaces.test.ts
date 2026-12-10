import { test, expect } from "bun:test";

import { executeTuff } from "../index.ts";

test('executeTuff("namespace Foo { out struct Point { x : I32, y : I32 } } let temp : Foo::Point = Foo::Point { x : 3, y : 4 }; temp.x + temp.y") => 7 (the spec case: an out struct, constructed and read through its qualified name)', () => {
  expect(
    executeTuff(
      `namespace Foo {
  out struct Point {
    x : I32,
    y : I32
  }
}

let temp : Foo::Point = Foo::Point { x : 3, y : 4 };
temp.x + temp.y
`
    )
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("namespace Foo { out fn bar() => 5 } Foo::bar()") => 5 (an out fn is called by its qualified path)', () => {
  expect(
    executeTuff("namespace Foo { out fn bar() => 5 } Foo::bar()")
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("namespace Foo { out struct P { x : I32 } out fn get(p : Foo::P) : I32 => p.x } Foo::get(Foo::P { x : 4 })") => 4 (an out fn takes an out struct parameter)', () => {
  expect(
    executeTuff(
      "namespace Foo { out struct P { x : I32 } out fn get(p : Foo::P) : I32 => p.x } Foo::get(Foo::P { x : 4 })"
    )
  ).toEqual({ isOk: true, value: 4 });
});
test('executeTuff("namespace Foo { namespace Bar { out struct P { x : I32 } } } let p : Foo::Bar::P = Foo::Bar::P { x : 2 }; p.x") => 2 (a nested namespace extends the path)', () => {
  expect(
    executeTuff(
      "namespace Foo { namespace Bar { out struct P { x : I32 } } } let p : Foo::Bar::P = Foo::Bar::P { x : 2 }; p.x"
    )
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("namespace Foo { type Id = I32; out struct P { x : Foo::Id } } let p : Foo::P = Foo::P { x : 3 }; p.x") => 3 (a namespaced type alias stands for its target in a namespaced struct field)', () => {
  expect(
    executeTuff(
      "namespace Foo { type Id = I32; out struct P { x : Foo::Id } } let p : Foo::P = Foo::P { x : 3 }; p.x"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("namespace Foo { struct P { x : I32 } } let p = P { x : 1 }; p.x") => Err (a namespaced struct is reachable only by its qualified name)', () => {
  const result = executeTuff(
    "namespace Foo { struct P { x : I32 } } let p = P { x : 1 }; p.x"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { fn bar() => 5 } bar()") => Err (a namespaced fn is reachable only by its qualified path)', () => {
  const result = executeTuff("namespace Foo { fn bar() => 5 } bar()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { out struct Box<T> { value : T } } let b = Foo::Box<I32> { value : 5 }; b.value") => 5 (a generic struct inside a namespace instantiates like any other)', () => {
  expect(
    executeTuff(
      "namespace Foo { out struct Box<T> { value : T } } let b = Foo::Box<I32> { value : 5 }; b.value"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("namespace Foo { out fn id<T>(v : T) => v } Foo::id<I32>(9)") => 9 (a generic fn inside a namespace instantiates like any other)', () => {
  expect(
    executeTuff(
      "namespace Foo { out fn id<T>(v : T) => v } Foo::id<I32>(9)"
    )
  ).toEqual({ isOk: true, value: 9 });
});
test('executeTuff("namespace Foo { out struct P { x : I32 } } let p = Foo::P { x : 1 }; p is Foo::P") => 1 (an is check names the struct by its qualified name and the brand matches)', () => {
  expect(
    executeTuff(
      "namespace Foo { out struct P { x : I32 } } let p = Foo::P { x : 1 }; p is Foo::P"
    )
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("namespace Foo { struct A { x : I32 } } namespace Foo { struct B { x : I32 } } 1") => Err (a namespace path is declared once per program)', () => {
  const result = executeTuff(
    "namespace Foo { struct A { x : I32 } } namespace Foo { struct B { x : I32 } } 1"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { let x = 1 } 1") => Err (a namespace body holds declarations only)', () => {
  const result = executeTuff("namespace Foo { let x = 1 } 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { fn bar() => 1 } fn f() => Foo::bar.this; 1") => Err (the X.this form names a function by its bare name)', () => {
  const result = executeTuff(
    "namespace Foo { fn bar() => 1 } fn f() => Foo::bar.this; 1"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { struct P { x : I32 } } let p = Foo::P { x : 1 }; p.x") => Err (a struct declared without out is private to its namespace)', () => {
  const result = executeTuff(
    "namespace Foo { struct P { x : I32 } } let p = Foo::P { x : 1 }; p.x"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { struct Inner { v : I32 } out fn get() : I32 => { let i = Foo::Inner { v : 7 }; i.v } } Foo::get()") => 7 (a private struct is reachable inside the namespace that declares it)', () => {
  expect(
    executeTuff(
      "namespace Foo { struct Inner { v : I32 } out fn get() : I32 => { let i = Foo::Inner { v : 7 }; i.v } } Foo::get()"
    )
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("namespace Foo { fn bar() => 5 } Foo::bar()") => Err (a fn declared without out is private to its namespace)', () => {
  const result = executeTuff("namespace Foo { fn bar() => 5 } Foo::bar()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { type Id = I32 } let x : Foo::Id = 1; x") => Err (a type alias declared without out is private to its namespace)', () => {
  const result = executeTuff(
    "namespace Foo { type Id = I32 } let x : Foo::Id = 1; x"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});