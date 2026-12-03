import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("this.x reads a name declared in the current block", () => {
  expect(interpretTuff("let x = 1; this.x")).toEqual({ ok: true, value: 1 });
});

test("this.x reads the innermost declaration, not an enclosing block's", () => {
  expect(interpretTuff("let x = 1; { let x = 2; this.x }")).toEqual({ ok: true, value: 2 });
});

test("this.x reads a name declared in an enclosing block", () => {
  expect(interpretTuff("let x = 1; { this.x }")).toEqual({ ok: true, value: 1 });
});

test("this is a reserved word, so it cannot be declared", () => {
  const result = interpretTuff("let this = 1; 1");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("this alone is the record of the names the innermost block declares", () => {
  expect(interpretTuff("fn Wrapper() => { let x = 1; this }; Wrapper().x")).toEqual({ ok: true, value: 1 });
});

test("this followed by a dot must be followed by a name", () => {
  const result = interpretTuff("let x = 1; this.");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain('Expected ".name" after "this"');
  }
});

test("this.p.x reads a field of a struct declared in the current block", () => {
  expect(interpretTuff("struct P { x : I32 } let p : P = P { x : 3 }; this.p.x")).toEqual({ ok: true, value: 3 });
});

test("this.a reads an array declared in an enclosing block", () => {
  expect(interpretTuff("let a = [1, 2]; { let y = this.a; 1 }")).toEqual({ ok: true, value: 1 });
});

test("this.s.f reads a struct declared in an enclosing block", () => {
  expect(interpretTuff("struct S { f : I32 } let s : S = S { f : 5 }; { let t = 1; this.s.f }")).toEqual({ ok: true, value: 5 });
});

test("this.p reads a parameter in a block-bodied function, as in an expression body", () => {
  expect(interpretTuff("fn f(p : I32) : I32 => { this.p }; f(3)")).toEqual({ ok: true, value: 3 });
  expect(interpretTuff("fn f(p : I32) : I32 => this.p; f(3)")).toEqual({ ok: true, value: 3 });
});

test("this.x reads an outer name from a function body", () => {
  expect(interpretTuff("let x = 1; fn f() : I32 => this.x; f()")).toEqual({ ok: true, value: 1 });
});

test("this.p reads a parameter from a block nested in a function body", () => {
  expect(interpretTuff("fn f(p : I32) : I32 => { { this.p } }; f(3)")).toEqual({ ok: true, value: 3 });
});

test("this.x does not see a let declared after it, as name does not", () => {
  const plain = interpretTuff("{ let y = x; let x = 1; y }");
  const local = interpretTuff("{ let y = this.x; let x = 1; y }");
  expect(local.ok).toBe(false);

  if (!local.ok && !plain.ok) {
    expect(local.error.kind).toBe(plain.error.kind);
    expect(local.error.message).toBe(plain.error.message);
  }
});

test("a nested block's record holds only the names that block declares", () => {
  expect(interpretTuff("fn Wrapper() => { let x = 1; { let y = 2; this } }; Wrapper().y")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("fn Wrapper() => { let x = 1; { let y = 2; this } }; Wrapper().x").ok).toBe(false);
});

test("a record read from a name keeps the block's fields", () => {
  expect(interpretTuff("fn Wrapper() => { let x = 1; this }; let w = Wrapper(); w.x")).toEqual({ ok: true, value: 1 });
});

test("a record cannot be used as a single value", () => {
  const result = interpretTuff("fn Wrapper() => { let x = 1; this }; Wrapper()");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("a field read on a call's result names the call in its error, not a hidden name", () => {
  const result = interpretTuff("fn g(x : I32) : I32 => x + 1; g(g(1)).x");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.message).toContain('"g()"');
    expect(result.error.message).not.toContain("#call");
  }
});

test("a function declared in a block is called through the record it returns", () => {
  expect(interpretTuff("fn Container() => { fn get() => 1; this }; Container().get()")).toEqual({ ok: true, value: 1 });
});

test("a function called through the record reads the block's lets", () => {
  expect(interpretTuff("fn Container() => { let x = 1; fn get() => x; this }; Container().get()")).toEqual({ ok: true, value: 1 });
});

test("a method call names a function that the record does not declare", () => {
  const result = interpretTuff("fn Container() => { fn get() => 1; this }; Container().missing()");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain('has no function "missing"');
});

test("a method call reaches the record's function, not a same-named function in an inner block", () => {
  expect(interpretTuff("fn Container() => { fn get() => 1; this }; { fn get() => 2; Container().get() }")).toEqual({ ok: true, value: 1 });
});
