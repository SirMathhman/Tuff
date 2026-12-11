import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test('executeTuff("") => 0', () => {
  expect(executeTuff("")).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("1") => 1', () => {
  expect(executeTuff("1")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("let x = true; x") => 1', () => {
  expect(executeTuff("let x = true; x")).toEqual({ isOk: true, value: 1 });
});
test("executeTuff(\"'a'\") => 97 (ASCII of 'a')", () => {
  expect(executeTuff("'a'")).toEqual({ isOk: true, value: 97 });
});
test('executeTuff("10") => 10', () => {
  expect(executeTuff("10")).toEqual({ isOk: true, value: 10 });
});
test('executeTuff("let seconds = 3600; seconds / 60") => 60', () => {
  expect(executeTuff("let seconds = 3600; seconds / 60")).toEqual({
    isOk: true,
    value: 60,
  });
});
test('executeTuff("process.exit(10)") => 10', () => {
  expect(executeTuff("process.exit(10)")).toEqual({ isOk: true, value: 10 });
});
test('executeTuff("args[1].length", "foo") => 3', () => {
  expect(executeTuff("args[1].length", "foo")).toEqual({
    isOk: true,
    value: 3,
  });
});
test('executeTuff("let array = [1, 2, 3]; array[0] + array[1] + array[2]") => 6', () => {
  expect(
    executeTuff("let array = [1, 2, 3]; array[0] + array[1] + array[2]")
  ).toEqual({ isOk: true, value: 6 });
});
test('executeTuff("let array = [1, true]; array[0]") => Err', () => {
  const result = executeTuff("let array = [1, true]; array[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let mut array = [0]; array[0] = 1; array[0]") => 1', () => {
  expect(
    executeTuff("let mut array = [0]; array[0] = 1; array[0]")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("let mut array = [0]; array[0] = true; array[0]") => Err', () => {
  const result = executeTuff("let mut array = [0]; array[0] = true; array[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("1 - -2") => 3', () => {
  expect(executeTuff("1 - -2")).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("2 * -3") => -6', () => {
  expect(executeTuff("2 * -3")).toEqual({ isOk: true, value: -6 });
});
test('executeTuff("-(1 + 2)") => -3', () => {
  expect(executeTuff("-(1 + 2)")).toEqual({ isOk: true, value: -3 });
});
test('executeTuff("+5") => 5', () => {
  expect(executeTuff("+5")).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("true + 1") => Err (arithmetic requires numbers)', () => {
  const result = executeTuff("true + 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("true && false") => 0', () => {
  expect(executeTuff("true && false")).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("false || true") => 1', () => {
  expect(executeTuff("false || true")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("!true") => 0', () => {
  expect(executeTuff("!true")).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("!1") => Err (logical operators require booleans)', () => {
  const result = executeTuff("!1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("1 && 2") => Err (logical operators require booleans)', () => {
  const result = executeTuff("1 && 2");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("-true") => Err (unary minus requires numbers)', () => {
  const result = executeTuff("-true");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("true % 2") => Err (arithmetic requires numbers)', () => {
  const result = executeTuff("true % 2");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("7 % 2") => 1', () => {
  expect(executeTuff("7 % 2")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("2 != 1") => 1', () => {
  expect(executeTuff("2 != 1")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("1 == 1") => 1', () => {
  expect(executeTuff("1 == 1")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("1 == true") => Err (equality requires matching kinds)', () => {
  const result = executeTuff("1 == true");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("1 < true") => Err (ordering requires numbers)', () => {
  const result = executeTuff("1 < true");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test("executeTuff(\"'a' < 'b'\") => 1 (character is a number)", () => {
  expect(executeTuff("'a' < 'b'")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("1 === 2") => Err (=== is not a Tuff operator)', () => {
  const result = executeTuff("1 === 2");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let x = if (true) 2 else 3; x") => 2', () => {
  expect(executeTuff("let x = if (true) 2 else 3; x")).toEqual({
    isOk: true,
    value: 2,
  });
});
test('executeTuff("let x = if (false) 2 else 3; x") => 3', () => {
  expect(executeTuff("let x = if (false) 2 else 3; x")).toEqual({
    isOk: true,
    value: 3,
  });
});
test('executeTuff("if (1) 2 else 3") => Err (condition must be boolean)', () => {
  const result = executeTuff("if (1) 2 else 3");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("if (true) 1 else true") => Err (branches must share a kind)', () => {
  const result = executeTuff("if (true) 1 else true");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("if (true) 2") => Err (else is required)', () => {
  const result = executeTuff("if (true) 2");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let mut x = 0; { x = 1; } x") => 1', () => {
  expect(executeTuff("let mut x = 0; { x = 1; } x")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; } x") => 1', () => {
  expect(
    executeTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; } x")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("let mut x = 1; x += 2; x") => 3', () => {
  expect(executeTuff("let mut x = 1; x += 2; x")).toEqual({
    isOk: true,
    value: 3,
  });
});
test('executeTuff("let mut x = 5; x -= 2; x") => 3', () => {
  expect(executeTuff("let mut x = 5; x -= 2; x")).toEqual({
    isOk: true,
    value: 3,
  });
});
test('executeTuff("let x = 1; x += 2; x") => Err (immutable target)', () => {
  const result = executeTuff("let x = 1; x += 2; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let mut x = 1; x += true; x") => Err (kind mismatch)', () => {
  const result = executeTuff("let mut x = 1; x += true; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let mut x = 0; while (x < 4) { x +=1; } x") => 4', () => {
  expect(executeTuff("let mut x = 0; while (x < 4) { x +=1; } x")).toEqual({
    isOk: true,
    value: 4,
  });
});
test('executeTuff("let mut x = 0; while (x < 2) x += 1; x") => 2 (bare body)', () => {
  expect(executeTuff("let mut x = 0; while (x < 2) x += 1; x")).toEqual({
    isOk: true,
    value: 2,
  });
});
test('executeTuff("while (false) let y = 1; 1") => 1 (bare let body)', () => {
  expect(executeTuff("while (false) let y = 1; 1")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("while (1) { } 1") => Err (condition must be boolean)', () => {
  const result = executeTuff("while (1) { } 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let x = match (true) { case true => 1; case _ => 2; }; x") => 1', () => {
  expect(
    executeTuff("let x = match (true) { case true => 1; case _ => 2; }; x")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("match (false) { case true => 1; case _ => 2; }") => 2', () => {
  expect(
    executeTuff("match (false) { case true => 1; case _ => 2; }")
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("match (true) { case true => 1; case false => 2; }") => 1 (exhaustive, no wildcard)', () => {
  expect(
    executeTuff("match (true) { case true => 1; case false => 2; }")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("match (true) { case true => 1; case _ => true; }") => Err (arms must share a kind)', () => {
  const result = executeTuff("match (true) { case true => 1; case _ => true; }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("match (1) { case true => 1; case _ => 2; }") => Err (pattern kind must match scrutinee)', () => {
  const result = executeTuff("match (1) { case true => 1; case _ => 2; }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("match (true) { case true => 1; }") => Err (wildcard required when not exhaustive)', () => {
  const result = executeTuff("match (true) { case true => 1; }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("args.length") => 1', () => {
  expect(executeTuff("args.length")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("args.length + args.length") => 2', () => {
  expect(executeTuff("args.length + args.length")).toEqual({
    isOk: true,
    value: 2,
  });
});
test('executeTuff("{ args.length }") => 1', () => {
  expect(executeTuff("{ args.length }")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("{ let x = args.length; x }") => 1', () => {
  expect(executeTuff("{ let x = args.length; x }")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let x = 0; x = 1; x") => Err', () => {
  const result = executeTuff("let x = 0; x = 1; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});
test('executeTuff("let mut x = 0; x = 1; x") => 1', () => {
  expect(executeTuff("let mut x = 0; x = 1; x")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let mut x = 0; let y = &mut x; *y = 1; x") => 1', () => {
  expect(
    executeTuff("let mut x = 0; let y = &mut x; *y = 1; x")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("undefinedThing") => Err (undefined name, compile)', () => {
  const result = executeTuff("undefinedThing");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let x = 1; let x = 2; x") => Err (duplicate binding, compile)', () => {
  const result = executeTuff("let x = 1; let x = 2; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("{ a: 1 }") is not mistaken for a block', () => {
  const result = executeTuff("{ a: 1 }");
  // An object literal is an expression, not a block: it must not be
  // rejected with the block-stripping heuristic's parse error.
  if (!result.isOk) {
    expect(result.error.message).not.toContain("'=>' expected");
  }
});
test('executeTuff("1 + `a`") => Err (non-number program value)', () => {
  const result = executeTuff("1 + `a`");
  expect(result.isOk).toBe(false);
});
test('executeTuff("1.5") => Err (non-integer exit code)', () => {
  const result = executeTuff("1.5");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});
test('executeTuff("NaN") => Err (non-finite exit code)', () => {
  const result = executeTuff("NaN");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});
test('executeTuff("Infinity") => Err (non-finite exit code)', () => {
  const result = executeTuff("Infinity");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});
test('executeTuff("process.exit(3)") => 3 still works', () => {
  expect(executeTuff("process.exit(3)")).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("process.exit(1.5)") => Err (exit code must be a finite integer)', () => {
  const result = executeTuff("process.exit(1.5)");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});
test('executeTuff("{ let x = 1; process.exit(&x) }") => Err (reference is not an exit code)', () => {
  const result = executeTuff("{ let x = 1; process.exit(&x) }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});
test('executeTuff("let x : I32; x = 1; x") => 1 (declaration without initializer, assigned)', () => {
  expect(executeTuff("let x : I32; x = 1; x")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let x : I32; x") => Err (read before any assignment)', () => {
  const result = executeTuff("let x : I32; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let x; x = 1; x") => Err (declaration without initializer or type)', () => {
  const result = executeTuff("let x; x = 1; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let x : I32; x = 1; x = 2; x") => Err (second assignment requires let mut)', () => {
  const result = executeTuff("let x : I32; x = 1; x = 2; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let mut x : I32; x = 1; x = 2; x") => 2', () => {
  expect(executeTuff("let mut x : I32; x = 1; x = 2; x")).toEqual({
    isOk: true,
    value: 2,
  });
});
test('executeTuff("fn f() => { let x : I32; x = 5; x }; f()") => 5 (declaration without initializer in a function body)', () => {
  expect(executeTuff("fn f() => { let x : I32; x = 5; x }; f()")).toEqual({
    isOk: true,
    value: 5,
  });
});
test('executeTuff("let p : [I32; 2]; p = [1, 2]; p[0]") => 1 (array annotation decides the binding\'s kind)', () => {
  expect(executeTuff("let p : [I32; 2]; p = [1, 2]; p[0]")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let x : I32; x = x + 1; 1") => Err (a self-read inside the initializing assignment stands before the assignment)', () => {
  const result = executeTuff("let x : I32; x = x + 1; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let x : I32; x = x; 1") => Err (a pure self-read is the checker defect, not the lint gate no-self-assign)', () => {
  const result = executeTuff("let x : I32; x = x; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let mut y = [1, 2]; let z = y; y = y[0]; 1") => Err (the moved gate decides the value before the revival clears it)', () => {
  const result = executeTuff("let mut y = [1, 2]; let z = y; y = y[0]; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let mut p : [I32; 2]; p[0] = 1; 1") => Err (an element write to an uninitialized binding is the compile defect, not the runtime TypeError)', () => {
  const result = executeTuff("let mut p : [I32; 2]; p[0] = 1; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { mut v : I32 } let mut s : P; s.v = 1; 1") => Err (a field write to an uninitialized binding is the compile defect)', () => {
  const result = executeTuff("struct P { mut v : I32 } let mut s : P; s.v = 1; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let a = 1; &a == &a") => 1 (an equality of two borrows reads their pointees)', () => {
  expect(executeTuff("let a = 1; &a == &a")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("let a = 1; let b = 1; &a == &b") => 1 (equal pointees compare equal, as the values themselves would)', () => {
  expect(executeTuff("let a = 1; let b = 1; &a == &b")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let a = 1; let b = 2; &a == &b") => 0 (unequal pointees are unequal, as the values are)', () => {
  expect(executeTuff("let a = 1; let b = 2; &a == &b")).toEqual({
    isOk: true,
    value: 0,
  });
});
test('executeTuff("let mut a = 1; &mut a == &mut a") => 1 (a mutable alias reads through like a snapshot)', () => {
  expect(executeTuff("let mut a = 1; &mut a == &mut a")).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff("let a = 1; &a == 1") => 0 (a mixed comparison keeps the box reading)', () => {
  expect(executeTuff("let a = 1; &a == 1")).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("let a = 1; let r = &a; r == r") => 1 (the same binding compared with itself stays equal)', () => {
  expect(executeTuff("let a = 1; let r = &a; r == r")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff(\"let a = [1]; let b = [1]; &a == &b\") => 0 (pointees compare as their own values do: two equal-but-distinct arrays are unequal, as a == b on them already is)", () => {
  expect(executeTuff("let a = [1]; let b = [1]; &a == &b")).toEqual({ isOk: true, value: 0 });
});
