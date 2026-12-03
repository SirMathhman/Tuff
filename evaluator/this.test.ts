import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("this.x reads a name declared in the current block", () => {
  expect(interpretTuff("let x = 1; this.x")).toEqual({ ok: true, value: 1 });
});

test("this.x reads the innermost declaration, not an enclosing block's", () => {
  expect(interpretTuff("let x = 1; { let x = 2; this.x }")).toEqual({ ok: true, value: 2 });
});

test("this.x does not read a name declared only in an enclosing block", () => {
  const result = interpretTuff("let x = 1; { this.x }");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain("is not declared in this block");
  }
});

test("this is a reserved word, so it cannot be declared", () => {
  const result = interpretTuff("let this = 1; 1");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("this must be followed by a dot and a name", () => {
  const result = interpretTuff("let x = 1; this");
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("invalid-source");
    expect(result.error.message).toContain('Expected ".name" after "this"');
  }
});

test("this.p.x reads a field of a struct declared in the current block", () => {
  expect(interpretTuff("struct P { x : I32 } let p : P = P { x : 3 }; this.p.x")).toEqual({ ok: true, value: 3 });
});

test("this.a does not read an array declared only in an enclosing block", () => {
  const result = interpretTuff("let a = [1, 2]; { let y = this.a; 1 }");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("this.s.f does not read a struct declared only in an enclosing block", () => {
  const result = interpretTuff("struct S { f : I32 } let s : S = S { f : 5 }; { let t = 1; this.s.f }");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("this.p reads a parameter in a block-bodied function, as in an expression body", () => {
  expect(interpretTuff("fn f(p : I32) : I32 => { this.p }; f(3)")).toEqual({ ok: true, value: 3 });
  expect(interpretTuff("fn f(p : I32) : I32 => this.p; f(3)")).toEqual({ ok: true, value: 3 });
});
