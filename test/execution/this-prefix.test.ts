import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test("executeTuff('let x = 1; this.x') => 1 (this is a transparent scope prefix)", () => {
  expect(executeTuff("let x = 1; this.x")).toEqual({ isOk: true, value: 1 });
});
test("executeTuff('fn f(x : I32) => this.x; f(5)') => 5 (this.x inside a function reads the innermost binding)", () => {
  expect(executeTuff("fn f(x : I32) => this.x; f(5)")).toEqual({
    isOk: true,
    value: 5,
  });
});
test("executeTuff('fn foo() => { let bar = 1; this.bar } foo()') => 1 (this.bar inside a block body reads the block-local binding)", () => {
  expect(executeTuff("fn foo() => { let bar = 1; this.bar } foo()")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('fn foo(bar : I32) => { this.bar } foo(1)') => 1 (this.bar inside a block body reads the parameter)", () => {
  expect(executeTuff("fn foo(bar : I32) => { this.bar } foo(1)")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('fn f() => 7; this.f()') => 7 (a top-level function reads through this)", () => {
  expect(
    executeTuff("fn f() => 7; this.f()")
  ).toEqual({ isOk: true, value: 7 });
});
test("executeTuff('fn get() => 1; this.get()') => 1 (a function named get calls through the prefix)", () => {
  expect(executeTuff("fn get() => 1; this.get()")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('fn foo() => { fn get() => 1; this.get() } foo()') => 1 (a function declared in a block body calls through the prefix)", () => {
  expect(executeTuff("fn foo() => { fn get() => 1; this.get() } foo()")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('let mut x = 1; this.x = 2; this.x') => 2 (assignment through this assigns the binding)", () => {
  expect(executeTuff("let mut x = 1; this.x = 2; this.x")).toEqual({
    isOk: true,
    value: 2,
  });
});
test("executeTuff('let x = 1; this.x = 2') => Err (an immutable binding stays immutable through this)", () => {
  const result = executeTuff("let x = 1; this.x = 2");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let x = 1; this.y') => Err (an unresolvable member is the undefined-name defect)", () => {
  const result = executeTuff("let x = 1; this.y");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let mut x = 1; let y = this; y.x') => 1 (bare this is the live top-level scope object)", () => {
  expect(executeTuff("let mut x = 1; let y = this; y.x")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('let mut x = 0; let mut y = this; this.y = 1; x') => 0 (writing through this.y reaches y and leaves x alone)", () => {
  expect(
    executeTuff("let mut x = 0; let mut y = this; this.y = 1; x")
  ).toEqual({ isOk: true, value: 0 });
});
test("executeTuff('fn f() => 7; let y = this; y.f()') => 7 (fn declarations are members of the scope object)", () => {
  expect(executeTuff("fn f() => 7; let y = this; y.f()")).toEqual({
    isOk: true,
    value: 7,
  });
});
test("executeTuff('let mut x = 1; let y = this; x = 2; y.x') => 2 (the scope object reads bindings live)", () => {
  expect(executeTuff("let mut x = 1; let y = this; x = 2; y.x")).toEqual({
    isOk: true,
    value: 2,
  });
});
test("executeTuff('this[0]') => 0 (indexing the scope object follows the value: undefined exits 0)", () => {
  expect(executeTuff("this[0]")).toEqual({ isOk: true, value: 0 });
});
test("executeTuff('this(1)') => Err (calling the scope object is the runtime not-a-function error)", () => {
  const result = executeTuff("this(1)");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("runtime");
});
test("executeTuff('let x = 1; this = 1') => Err (this is the scope view, not a place to assign)", () => {
  const result = executeTuff("let x = 1; this = 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).not.toContain("undefined name");
  }
});
test("executeTuff('let x = 1; &mut this') => Err (this is the scope view, not a variable to alias)", () => {
  const result = executeTuff("let x = 1; &mut this");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).not.toContain("undefined name");
  }
});
test("executeTuff('fn Outer() => { fn Inner() => this is Inner; Inner() } Outer()') => 1 (a nested function's this reads its own scope-chain view)", () => {
  expect(
    executeTuff("fn Outer() => { fn Inner() => this is Inner; Inner() } Outer()")
  ).toEqual({ isOk: true, value: 1 });
});
test("executeTuff('let x = 1; Global.this.x') => 1 (Global.this is the explicit global scope reference)", () => {
  expect(executeTuff("let x = 1; Global.this.x")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('let x = 1; Global.x') => Err (Global means nothing outside the Global.this form)", () => {
  const result = executeTuff("let x = 1; Global.x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let x = 1; Global.this.x = 2; x') => Err (a member write through the view joins the member-write family)", () => {
  const result = executeTuff("let x = 1; Global.this.x = 2; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('let x = 1; fn Outer() => { let x = 99; fn Inner() => Global.this.x; Inner() } Outer()') => 1 (Global.this reaches the program view from any depth)", () => {
  expect(
    executeTuff(
      "let x = 1; fn Outer() => { let x = 99; fn Inner() => Global.this.x; Inner() } Outer()"
    )
  ).toEqual({ isOk: true, value: 1 });
});
test("executeTuff('let x = 1; fn Outer() => { let x = 99; fn Inner() => this.x; Inner() } Outer()') => 99 (the desugared read still sees the innermost binding)", () => {
  expect(
    executeTuff(
      "let x = 1; fn Outer() => { let x = 99; fn Inner() => this.x; Inner() } Outer()"
    )
  ).toEqual({ isOk: true, value: 99 });
});
test("executeTuff('fn Outer() : Bool => { Outer.this is Outer } Outer()') => 1 (X.this names the view of the function X)", () => {
  expect(
    executeTuff("fn Outer() : Bool => { Outer.this is Outer } Outer()")
  ).toEqual({ isOk: true, value: 1 });
});
