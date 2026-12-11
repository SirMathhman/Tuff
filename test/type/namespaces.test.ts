import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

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
test('executeTuff("namespace Foo { struct Inner { v : I32 } namespace Bar { out fn get() : I32 => { let i = Foo::Inner { v : 7 }; i.v } } } Foo::Bar::get()") => 7 (a private declaration is reachable from a nested namespace)', () => {
  expect(
    executeTuff(
      "namespace Foo { struct Inner { v : I32 } namespace Bar { out fn get() : I32 => { let i = Foo::Inner { v : 7 }; i.v } } } Foo::Bar::get()"
    )
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("namespace A { struct S { v : I32 } } namespace B { out fn get() : I32 => { let s = A::S { v : 1 }; s.v } } B::get()") => Err (a private declaration is unreachable from a sibling namespace)', () => {
  const result = executeTuff(
    "namespace A { struct S { v : I32 } } namespace B { out fn get() : I32 => { let s = A::S { v : 1 }; s.v } } B::get()"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { fn fact(n : I32) : I32 => if (n < 2) 1 else n * Foo::fact(n - 1); out fn run() : I32 => Foo::fact(5) } Foo::run()") => 120 (a private fn recurses through its qualified name)', () => {
  expect(
    executeTuff(
      "namespace Foo { fn fact(n : I32) : I32 => if (n < 2) 1 else n * Foo::fact(n - 1); out fn run() : I32 => Foo::fact(5) } Foo::run()"
    )
  ).toEqual({ isOk: true, value: 120 });
});
test('executeTuff("namespace Foo { out fn bar() => 5 } let f = Foo::bar; f()") => 5 (a fn value carries its qualified declaration)', () => {
  expect(
    executeTuff("namespace Foo { out fn bar() => 5 } let f = Foo::bar; f()")
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("namespace Foo { out struct Q { v : I32 } struct P<T> { w : T } } let q = Foo::P<Foo::Q> { w : Foo::Q { v : 1 } }; q.w.v") => Err (a type argument naming a private struct is checked where it stands)', () => {
  const result = executeTuff(
    "namespace Foo { out struct Q { v : I32 } struct P<T> { w : T } } let q = Foo::P<Foo::Q> { w : Foo::Q { v : 1 } }; q.w.v"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { struct P<T> { w : T } out fn mk(v : I32) : I32 => { let p = Foo::P<I32> { w : v }; p.w } } Foo::mk(3)") => 3 (a type argument naming a private struct passes inside the namespace)', () => {
  expect(
    executeTuff(
      "namespace Foo { struct P<T> { w : T } out fn mk(v : I32) : I32 => { let p = Foo::P<I32> { w : v }; p.w } } Foo::mk(3)"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("let namespace = 5; namespace") => 5 (the namespace keyword stays a plain identifier)', () => {
  expect(executeTuff("let namespace = 5; namespace")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("{ namespace Foo { out fn bar() => 5 } 1 }") => Err (a namespace stands at the program top level, not in a block position)', () => {
  const result = executeTuff("{ namespace Foo { out fn bar() => 5 } 1 }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace Foo { out fn bar() => { out let x = 5; x } } let r = Foo::bar(); r.x") => 5 (an exported fn whose body declares out bindings returns its record like any other fn)', () => {
  expect(
    executeTuff(
      "namespace Foo { out fn bar() => { out let x = 5; x } } let r = Foo::bar(); r.x"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("namespace A { object C { out fn f() => 1 } } fn g() => A::C.this.f(); g()") => Err (a private object\'s record is no reachable qualified name from outside)', () => {
  const result = executeTuff("namespace A { object C { out fn f() => 1 } } fn g() => A::C.this.f(); g()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace A { object C { out fn f() => 1 } } namespace B { out fn g() => A::C.this.f() } B::g()") => Err (a private object\'s record is no reachable qualified name from a sibling namespace)', () => {
  const result = executeTuff("namespace A { object C { out fn f() => 1 } } namespace B { out fn g() => A::C.this.f() } B::g()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("namespace A { object C { out fn f() => 1 } out fn g() => A::C.this.f() } A::g()") => 1 (privacy is lexical: the record reads inside the namespace that declares it)', () => {
  expect(executeTuff("namespace A { object C { out fn f() => 1 } out fn g() => A::C.this.f() } A::g()")).toEqual({ isOk: true, value: 1 });
});
