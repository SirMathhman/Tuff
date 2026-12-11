import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test('executeTuff("object Counter { ... } Counter.add().add().add().getAmount()") => 3 (the spec: a singleton with private state, out-fn members, and the record self-reference)', () => {
  const spec = `object Counter {
  let mut amount = 0;

  out fn add() => {
    amount += 1;
    Counter.this
  }

  out fn getAmount() => amount;
}

Counter.add().add().add().getAmount()`;
  expect(executeTuff(spec)).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("object C { let mut n = 0; out fn add() => { n += 1; C.this } out fn get() => n; } C.add(); C.add().get()") => 2 (the singleton: one instance, state persisting across uses)', () => {
  expect(
    executeTuff(
      "object C { let mut n = 0; out fn add() => { n += 1; C.this } out fn get() => n; } C.add(); C.add().get()"
    )
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("let mut x = 0; object C { x = 5; out fn get() => x; } x") => 0 (lazy: an unused object\'s body never runs)', () => {
  expect(
    executeTuff("let mut x = 0; object C { x = 5; out fn get() => x; } x")
  ).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("object C { out fn f() => 1; } C()") => Err (the object\'s name is not callable — there is always one instance)', () => {
  const result = executeTuff("object C { out fn f() => 1; } C()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("object C { out let x = 5; } C.this.x") => 5 (the record form reads the record wherever the name resolves)', () => {
  expect(executeTuff("object C { out let x = 5; } C.this.x")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("object C { let base = 40; fn helper() => base + 1; out fn get() => helper(); } C.get()") => 41 (private declarations stay out of the record; members closure-read them)', () => {
  expect(
    executeTuff(
      "object C { let base = 40; fn helper() => base + 1; out fn get() => helper(); } C.get()"
    )
  ).toEqual({ isOk: true, value: 41 });
});
test('executeTuff("fn f() => { object C { let mut n = 1; out fn add() => { n += 1; C.this } out fn get() => n; } C.add().get() } f()") => 2 (an object stands in a function body)', () => {
  expect(
    executeTuff(
      "fn f() => { object C { let mut n = 1; out fn add() => { n += 1; C.this } out fn get() => n; } C.add().get() } f()"
    )
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("namespace N { out object C { let mut n = 0; out fn add() => { n += 1; N::C.this } out fn get() => n; } } N::C.add().add().get()") => 2 (a namespaced object joins the qualified names; its members self-reference by the qualified name)', () => {
  expect(
    executeTuff(
      "namespace N { out object C { let mut n = 0; out fn add() => { n += 1; N::C.this } out fn get() => n; } } N::C.add().add().get()"
    )
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("namespace A { object C { out fn f() => 1; } } namespace B { out fn g() => A::C.f() } B::g()") => Err (a private namespaced object is unreachable from a sibling namespace)', () => {
  const result = executeTuff(
    "namespace A { object C { out fn f() => 1; } } namespace B { out fn g() => A::C.f() } B::g()"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let object = 5; object") => 5 (the keyword stays a plain identifier outside the declaration shape)', () => {
  expect(executeTuff("let object = 5; object")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("object C { out fn f() => 1 } fn g() => { let C = 5; C }; g()") => 5 (a block-local binding shadows an object name: the identifier is the binding)', () => {
  expect(executeTuff("object C { out fn f() => 1 } fn g() => { let C = 5; C }; g()")).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("object C { out fn f() => 1 } fn g(C : I32) => C; g(9)") => 9 (a parameter shadows an object name)', () => {
  expect(executeTuff("object C { out fn f() => 1 } fn g(C : I32) => C; g(9)")).toEqual({ isOk: true, value: 9 });
});
test('executeTuff("object C { let C = 7; out fn f() => C } C.f()") => 7 (a body declaration shadows an object name inside the object)', () => {
  expect(executeTuff("object C { let C = 7; out fn f() => C } C.f()")).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("object C { out let x = 3 } fn h() => { fn g() => { let v = this; v.C }; g() }; h()") => 0 (an object name joins no nested view: the member read is the undefined family, not the engine\'s ReferenceError)', () => {
  expect(executeTuff("object C { out let x = 3 } fn h() => { fn g() => { let v = this; v.C }; g() }; h()")).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("object C { out let x = 3; out fn f() => { let v = this; v.C } } C.f()") => 0 (an object name joins no member view)', () => {
  expect(executeTuff("object C { out let x = 3; out fn f() => { let v = this; v.C } } C.f()")).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("object Foo {} &Foo == &Foo") => 1 (the spec: an equality of two borrows of one record reads the record identity)', () => {
  expect(executeTuff("object Foo {} &Foo == &Foo")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("object Foo {} object Bar {} &Foo == &Bar") => 0 (two records are two identities)', () => {
  expect(executeTuff("object Foo {} object Bar {} &Foo == &Bar")).toEqual({
    isOk: true,
    value: 0,
  });
});
test('executeTuff("object C { out let x = 1 } let r = &C; let s = &C; r == s") => 1 (two borrows of one record compare equal through their pointees)', () => {
  expect(
    executeTuff("object C { out let x = 1 } let r = &C; let s = &C; r == s")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("object C { out let x = 1 } &C == C") => 0 (a mixed comparison keeps the box reading)', () => {
  expect(executeTuff("object C { out let x = 1 } &C == C")).toEqual({
    isOk: true,
    value: 0,
  });
});
test('executeTuff("object Foo {} &Foo != &Foo") => 0 (the inequality is symmetric with the equality)', () => {
  expect(executeTuff("object Foo {} &Foo != &Foo")).toEqual({
    isOk: true,
    value: 0,
  });
});
