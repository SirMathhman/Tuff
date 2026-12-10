import { test, expect } from "bun:test";

import { executeTuff } from "./index.ts";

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

test('executeTuff("100 is Int") => 1', () => {
  expect(executeTuff("100 is Int")).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("1.5 is Int") => 0 (Int means an integer)', () => {
  expect(executeTuff("1.5 is Int")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("true is Int") => 0 (a failed check is a value, not an error)', () => {
  expect(executeTuff("true is Int")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("true is Bool") => 1', () => {
  expect(executeTuff("true is Bool")).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("100 is Foo") => Err (unknown type name)', () => {
  const result = executeTuff("100 is Foo");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});

test('executeTuff("[true, true] is [Bool; 2]") => 1', () => {
  expect(executeTuff("[true, true] is [Bool; 2]")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("[true, true] is [Int; 2]") => 0 (elements must be integers)', () => {
  expect(executeTuff("[true, true] is [Int; 2]")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("[true] is [Bool; 2]") => 0 (length is exact)', () => {
  expect(executeTuff("[true] is [Bool; 2]")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("[true, true, true] is [Bool; 2]") => 0 (too long is still a miss)', () => {
  expect(executeTuff("[true, true, true] is [Bool; 2]")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("true is [Bool; 2]") => 0 (a non-array operand)', () => {
  expect(executeTuff("true is [Bool; 2]")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("let mut x = 0; let y = &mut x; y is *mut Int") => 1', () => {
  expect(
    executeTuff("let mut x = 0; let y = &mut x; y is *mut Int")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let mut x = true; let y = &mut x; y is *mut Int") => 0 (pointee must match)', () => {
  expect(
    executeTuff("let mut x = true; let y = &mut x; y is *mut Int")
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let x = 1; let y = &x; y is *mut Int") => 0 (shared is not *mut)', () => {
  expect(executeTuff("let x = 1; let y = &x; y is *mut Int")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("1 is *mut Int") => 0 (a non-reference operand)', () => {
  expect(executeTuff("1 is *mut Int")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let mut x = true; let y = &mut x; y is *mut Bool") => 1', () => {
  expect(
    executeTuff("let mut x = true; let y = &mut x; y is *mut Bool")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let mut x = 0; let y = &x; y is *Int") => 1', () => {
  expect(executeTuff("let mut x = 0; let y = &x; y is *Int")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("let mut x = true; let y = &x; y is *Int") => 0 (pointee must match)', () => {
  expect(executeTuff("let mut x = true; let y = &x; y is *Int")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("let mut x = 0; let y = &mut x; y is *Int") => 0 (mutable is not *)', () => {
  expect(
    executeTuff("let mut x = 0; let y = &mut x; y is *Int")
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("1 is *Int") => 0 (a non-reference operand)', () => {
  expect(executeTuff("1 is *Int")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let mut x = 0; let y = &x; x = true; y is *Int") => 1 (shared boxes snapshot)', () => {
  expect(
    executeTuff("let mut x = 0; let y = &x; x = true; y is *Int")
  ).toEqual({ isOk: true, value: 1 });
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

test('executeTuff("let  y = { let x = 1; &x }; *y") => Err', () => {
  const result = executeTuff("let  y = { let x = 1; &x }; *y");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
  }
});

test('executeTuff("let x = 1; let  y = { &x }; *y") => 1', () => {
  expect(executeTuff("let x = 1; let  y = { &x }; *y")).toEqual({
    isOk: true,
    value: 1,
  });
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

test('executeTuff("100U8 is U8") => 1', () => {
  expect(executeTuff("100U8 is U8")).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("100 is U8") => 0 (a plain integer is the generic Int, not U8)', () => {
  expect(executeTuff("100 is U8")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("300 is U8") => 0 (plain value outside the range)', () => {
  expect(executeTuff("300 is U8")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("300U8") => Err (suffix range-checked at compile time)', () => {
  const result = executeTuff("300U8");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("100U8") => 100 (the suffix is stripped; the value is plain)', () => {
  expect(executeTuff("100U8")).toEqual({ isOk: true, value: 100 });
});

test('executeTuff("-5 is I8") => 0 (a plain integer collapses to I32, not I8)', () => {
  expect(executeTuff("-5 is I8")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let mut x = 100; let y = &mut x; y is *mut U8") => 0 (the pointee tag decides, not its value range)', () => {
  expect(
    executeTuff("let mut x = 100; let y = &mut x; y is *mut U8")
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let x = 100U8; x is Int && x is U8 && !(x is I32)") => 1', () => {
  expect(
    executeTuff("let x = 100U8; x is Int && x is U8 && !(x is I32)")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("1 is I32") => 1 (the generic Int collapses to I32)', () => {
  expect(executeTuff("1 is I32")).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("100U8 + 200U8") => Err (tagged literal arithmetic is checked at compile time)', () => {
  const result = executeTuff("100U8 + 200U8");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("100U8 + 1 is U8") => 1 (U8 + Int becomes U8)', () => {
  expect(executeTuff("100U8 + 1 is U8")).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("[1, 2] is [U8; 2]") => 0 (element tags decide: a plain integer is not U8)', () => {
  expect(executeTuff("[1, 2] is [U8; 2]")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let x = 0; let y = &x; &y is **I32") => 1', () => {
  expect(executeTuff("let x = 0; let y = &x; &y is **I32")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("let mut x = 0; let y = &mut x; &y is **mut I32") => 1 (mixed nesting)', () => {
  expect(
    executeTuff("let mut x = 0; let y = &mut x; &y is **mut I32")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let x = 0; let y = &x; &y is *I32") => 0 (the pointee is a box, not an integer)', () => {
  expect(executeTuff("let x = 0; let y = &x; &y is *I32")).toEqual({
    isOk: true,
    value: 0,
  });
});

test('executeTuff("let mut x = 0; let y = &mut x; &y is **I32") => 0 (the inner box is a mutable one)', () => {
  expect(
    executeTuff("let mut x = 0; let y = &mut x; &y is **I32")
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let x = 0; let y = &x; let z = &y; &z is ***I32") => 1 (three levels)', () => {
  expect(
    executeTuff("let x = 0; let y = &x; let z = &y; &z is ***I32")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let x : U8 = 100U8; x") => 100', () => {
  expect(executeTuff("let x : U8 = 100U8; x")).toEqual({
    isOk: true,
    value: 100,
  });
});

test('executeTuff("let x : U8 = 100; x is U8") => 1 (a generic initializer adapts to the annotation)', () => {
  expect(executeTuff("let x : U8 = 100; x is U8")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("let x : U8 = 100U16;") => Err (a specific annotation requires the matching specific tag)', () => {
  const result = executeTuff("let x : U8 = 100U16;");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let x : U8 = 300;") => Err (a generic initializer must fit the annotation range)', () => {
  const result = executeTuff("let x : U8 = 300;");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let x : Int = 100U8; x is U8") => 1 (Int is the supertype of every integer tag)', () => {
  expect(executeTuff("let x : Int = 100U8; x is U8")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("let b : Bool = true; b is Bool") => 1', () => {
  expect(executeTuff("let b : Bool = true; b is Bool")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("let mut x : U8 = 100U8; x = 5; x is U8") => 1 (the annotation persists through assignment)', () => {
  expect(
    executeTuff("let mut x : U8 = 100U8; x = 5; x is U8")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let mut x : U8 = 100U8; x = 300U16;") => Err (an assignment must satisfy the annotation)', () => {
  const result = executeTuff("let mut x : U8 = 100U8; x = 300U16;");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let a : [U8; 2] = [1, 2, 3];") => Err (an array annotation checks the element count)', () => {
  const result = executeTuff("let a : [U8; 2] = [1, 2, 3];");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let mut x = 100U8; let y : *mut U8 = &mut x; y is *mut U8") => 1', () => {
  expect(
    executeTuff("let mut x = 100U8; let y : *mut U8 = &mut x; y is *mut U8")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let x = 100U8; let y : *mut U8 = &x;") => Err (a reference annotation checks mutability)', () => {
  const result = executeTuff("let x = 100U8; let y : *mut U8 = &x;");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let array = [1, 2, 3]; let ptr : *[I32; 3] = &array; ptr[0] + ptr[1] + ptr[2]") => 6', () => {
  expect(
    executeTuff(
      "let array = [1, 2, 3]; let ptr : *[I32; 3] = &array; ptr[0] + ptr[1] + ptr[2]"
    )
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("let mut array = [1, 2, 3]; let ptr : *mut [I32; 3] = &mut array; ptr[0] + ptr[1] + ptr[2]") => 6 (a mutable reference to an array)', () => {
  expect(
    executeTuff(
      "let mut array = [1, 2, 3]; let ptr : *mut [I32; 3] = &mut array; ptr[0] + ptr[1] + ptr[2]"
    )
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("fn sum3(ptr : *[I32; 3]) => ptr[0] + ptr[1] + ptr[2]; let array = [1, 2, 3]; sum3(&array)") => 6 (indexing through a reference parameter)', () => {
  expect(
    executeTuff(
      "fn sum3(ptr : *[I32; 3]) => ptr[0] + ptr[1] + ptr[2]; let array = [1, 2, 3]; sum3(&array)"
    )
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("let array = [1, 2, 3]; let ptr : *[I32; 3] = &array; ptr is *[I32; 3]") => 1 (an is check against a reference to an array)', () => {
  expect(
    executeTuff(
      "let array = [1, 2, 3]; let ptr : *[I32; 3] = &array; ptr is *[I32; 3]"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let array = [true, false, true]; let ptr : *[I32; 3] = &array; 0") => Err (the pointee kind must match the annotation)', () => {
  const result = executeTuff(
    "let array = [true, false, true]; let ptr : *[I32; 3] = &array; 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let x = 1; let ptr : *[I32; 3] = &x; 0") => Err (the pointee must be a known array)', () => {
  const result = executeTuff("let x = 1; let ptr : *[I32; 3] = &x; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let a = &[1, 2, 3]; let p : *[I32; 3] = a; 0") => Err (an invisible pointee is rejected)', () => {
  const result = executeTuff("let a = &[1, 2, 3]; let p : *[I32; 3] = a; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let array = [1, 2, 3]; let mut ptr : *[I32; 3] = &array; ptr[0] = 5; ptr[1]") => Err (a write through a shared reference)', () => {
  const result = executeTuff(
    "let array = [1, 2, 3]; let mut ptr : *[I32; 3] = &array; ptr[0] = 5; ptr[1]"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let mut array = [1, 2, 3]; let mut ptr : *mut [I32; 3] = &mut array; ptr[0] = true; ptr[1] + ptr[2]") => Err (the pointee array kind decides an element assignment)', () => {
  const result = executeTuff(
    "let mut array = [1, 2, 3]; let mut ptr : *mut [I32; 3] = &mut array; ptr[0] = true; ptr[1] + ptr[2]"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let mut array = [1, 2, 3]; let mut ptr : *mut [I32; 3] = &mut array; ptr[0] = 10; ptr[0] + ptr[1]") => 12 (a write through a mutable reference)', () => {
  expect(
    executeTuff(
      "let mut array = [1, 2, 3]; let mut ptr : *mut [I32; 3] = &mut array; ptr[0] = 10; ptr[0] + ptr[1]"
    )
  ).toEqual({ isOk: true, value: 12 });
});

test('executeTuff("let mut array = [1, 2, 3]; let p = &mut array; p[0] = 10; p[0]") => 10 (a write through a mutable reference held by an immutable binding)', () => {
  expect(
    executeTuff("let mut array = [1, 2, 3]; let p = &mut array; p[0] = 10; p[0]")
  ).toEqual({ isOk: true, value: 10 });
});

test('executeTuff("fn f(p : *mut [I32; 3]) => { p[0] = 5; p[0] }; let mut a = [1, 2, 3]; f(&mut a)") => 5 (a write through a mutable reference parameter; needs R2)', () => {
  expect(
    executeTuff(
      "fn f(p : *mut [I32; 3]) => { p[0] = 5; p[0] }; let mut a = [1, 2, 3]; f(&mut a)"
    )
  ).toEqual({ isOk: true, value: 5 });
});

test('executeTuff("fn f(p : *mut I32) => { *p = 5; *p }; let mut x = 1; f(&mut x)") => 5 (assigning through a mutable reference parameter)', () => {
  expect(
    executeTuff("fn f(p : *mut I32) => { *p = 5; *p }; let mut x = 1; f(&mut x)")
  ).toEqual({ isOk: true, value: 5 });
});

test('executeTuff("fn f(p : *mut I32) => *p; let mut x = 1; f(&mut x)") => 1 (reading through a mutable reference parameter)', () => {
  expect(
    executeTuff("fn f(p : *mut I32) => *p; let mut x = 1; f(&mut x)")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("fn f(p : *I32) => *p; let x = 1; f(&x)") => 1 (reading through a shared reference parameter)', () => {
  expect(
    executeTuff("fn f(p : *I32) => *p; let x = 1; f(&x)")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let ptr : *[I32; 5] = &[1, 2, 3]; ptr[0]") => Err (the pointee array length must match the annotation)', () => {
  const result = executeTuff("let ptr : *[I32; 5] = &[1, 2, 3]; ptr[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let ptr : *[I32; 3] = &[1, 2, 3]; ptr[0] + ptr[1] + ptr[2]") => 6 (a reference to an array literal)', () => {
  expect(
    executeTuff("let ptr : *[I32; 3] = &[1, 2, 3]; ptr[0] + ptr[1] + ptr[2]")
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("let array = [1, 2, 3]; let p = &array; let q = p; q[0]") => 1 (indexing through a reference copied into another binding)', () => {
  expect(
    executeTuff("let array = [1, 2, 3]; let p = &array; let q = p; q[0]")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("fn f(p : *[I32; 3]) => { let q = p; q[0] }; let array = [1, 2, 3]; f(&array)") => 1 (indexing through a reference copied inside a function)', () => {
  expect(
    executeTuff(
      "fn f(p : *[I32; 3]) => { let q = p; q[0] }; let array = [1, 2, 3]; f(&array)"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let array = [1, 2, 3]; let ptr : *[I32] = &array; ptr[0] + ptr[1] + ptr[2]") => 6', () => {
  expect(
    executeTuff(
      "let array = [1, 2, 3]; let ptr : *[I32] = &array; ptr[0] + ptr[1] + ptr[2]"
    )
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("let ptr : *[I32] = &[1, 2, 3]; ptr[0] + ptr[1] + ptr[2]") => 6 (an unsized pointee over a literal site)', () => {
  expect(
    executeTuff("let ptr : *[I32] = &[1, 2, 3]; ptr[0] + ptr[1] + ptr[2]")
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("let array = [true, false, true]; let ptr : *[I32] = &array; 0") => Err (the element kind is still enforced)', () => {
  const result = executeTuff(
    "let array = [true, false, true]; let ptr : *[I32] = &array; 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let array = [1, 2, 3]; let ptr : *[I32] = &array; ptr is *[I32]") => 1 (an is check against an unsized pointee)', () => {
  expect(
    executeTuff(
      "let array = [1, 2, 3]; let ptr : *[I32] = &array; ptr is *[I32]"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let array = [1, 2]; let ptr : *[I32] = &array; ptr is *[I32]") => 1 (an unsized pointee constrains no length)', () => {
  expect(
    executeTuff(
      "let array = [1, 2]; let ptr : *[I32] = &array; ptr is *[I32]"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("let a : [I32] = [1, 2, 3]; 0") => Err (the unsized form belongs to pointees alone)', () => {
  const result = executeTuff("let a : [I32] = [1, 2, 3]; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let array = [1, 2]; let ptr : *[I32; 3] = &array; ptr is *[I32; 3]") => 0 (a sized pointee still constrains its length)', () => {
  expect(
    executeTuff(
      "let array = [1, 2]; let ptr : *[I32; 3] = &array; ptr is *[I32; 3]"
    )
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("let array = [1, 2]; array is [I32; 3]") => 0 (an array is check constrains its length)', () => {
  expect(
    executeTuff("let array = [1, 2]; array is [I32; 3]")
  ).toEqual({ isOk: true, value: 0 });
});

test("executeTuff('\"test\" is *Str') => 1", () => {
  expect(executeTuff('"test" is *Str')).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('\"test\" is Str[4]') => 0", () => {
  expect(executeTuff('"test" is Str[4]')).toEqual({ isOk: true, value: 0 });
});

test("executeTuff('5 is *Str') => 0 (a non-string fails *Str)", () => {
  expect(executeTuff("5 is *Str")).toEqual({ isOk: true, value: 0 });
});

test("executeTuff('let s = \"test\"; &s is *Str') => 0 (a reference box is not static-data pointer)", () => {
  expect(executeTuff('let s = "test"; &s is *Str')).toEqual({
    isOk: true,
    value: 0,
  });
});

test("executeTuff('[\"a\", \"b\", \"c\", \"d\"] is Str[4]') => 1 (the postfix array checks its elements)", () => {
  expect(executeTuff('["a", "b", "c", "d"] is Str[4]')).toEqual({
    isOk: true,
    value: 1,
  });
});

test("executeTuff('let a = [\"x\", \"y\", \"z\"]; &a is *Str[3]') => 1 (the pointee carries the Str postfix)", () => {
  expect(
    executeTuff('let a = ["x", "y", "z"]; &a is *Str[3]')
  ).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('let s : Str = \"ok\"; s.length') => 2 (a Str annotation accepts strings)", () => {
  expect(executeTuff('let s : Str = "ok"; s.length')).toEqual({
    isOk: true,
    value: 2,
  });
});

test("executeTuff('let s : Str = 1; 0') => Err (a Str annotation rejects non-strings)", () => {
  const result = executeTuff("let s : Str = 1; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('let a = [\"x\", \"y\", \"z\"]; let ptr : *Str[3] = &a; ptr[0].length') => 1 (*Str[3] points at an array of Strs)", () => {
  expect(
    executeTuff(
      'let a = ["x", "y", "z"]; let ptr : *Str[3] = &a; ptr[0].length'
    )
  ).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('let s : Str = \"ok\"; s is Str') => 1 (a Str binding passes the Str is check)", () => {
  expect(executeTuff('let s : Str = "ok"; s is Str')).toEqual({
    isOk: true,
    value: 1,
  });
});

test("executeTuff('\"x\" is Str') => 1 (a string literal passes the Str is check)", () => {
  expect(executeTuff('"x" is Str')).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('5 is Str') => 0 (a non-string fails the Str is check)", () => {
  expect(executeTuff("5 is Str")).toEqual({ isOk: true, value: 0 });
});

test("executeTuff('fn f() : Str => \"hi\"; let s : Str = f(); s.length') => 2 (a Str-returning call suits a Str annotation)", () => {
  expect(
    executeTuff('fn f() : Str => "hi"; let s : Str = f(); s.length')
  ).toEqual({ isOk: true, value: 2 });
});

test("executeTuff('fn f() : Str => \"hi\"; fn g() : Str => f(); g().length') => 2 (a Str-returning call suits a Str return annotation)", () => {
  expect(
    executeTuff('fn f() : Str => "hi"; fn g() : Str => f(); g().length')
  ).toEqual({ isOk: true, value: 2 });
});

test("executeTuff('fn f() => [\"a\", \"b\"]; let g : () => [Str; 2] = f; g()[0].length') => 1 (a string array infers the Str element type)", () => {
  expect(
    executeTuff('fn f() => ["a", "b"]; let g : () => [Str; 2] = f; g()[0].length')
  ).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('fn f() => [1, 2]; let g : () => [Int; 2] = f; g()[0]') => 1 (integer array inference is unchanged)", () => {
  expect(
    executeTuff("fn f() => [1, 2]; let g : () => [Int; 2] = f; g()[0]")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("fn h(x : (Int) => Int) => x(5); fn g(p : Str) => p.length; h(g)") => Err (an Int parameter type does not accept a Str parameter)', () => {
  const result = executeTuff(
    "fn h(x : (Int) => Int) => x(5); fn g(p : Str) => p.length; h(g)"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('fn g(p : Str) => p.length; let f : (Str) => Int = g; f(\"ab\")') => 2 (a Str parameter matches a Str function type)", () => {
  expect(
    executeTuff('fn g(p : Str) => p.length; let f : (Str) => Int = g; f("ab")')
  ).toEqual({ isOk: true, value: 2 });
});

test("executeTuff('fn g(p : Str) => p.foo; g(\"x\")') => Err (a Str parameter's members follow the string member rule)", () => {
  const result = executeTuff('fn g(p : Str) => p.foo; g("x")');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('fn g(p : Str) => p.length; g(\"x\")') => 1 (the string member rule still allows length)", () => {
  expect(
    executeTuff('fn g(p : Str) => p.length; g("x")')
  ).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('let x = 1; this.x') => 1 (this is a transparent scope prefix)", () => {
  expect(executeTuff("let x = 1; this.x")).toEqual({ isOk: true, value: 1 });
});

test("executeTuff('fn f(x : I32) => this.x; f(5)') => 5 (this.x inside a function reads the innermost binding)", () => {
  expect(executeTuff("fn f(x : I32) => this.x; f(5)")).toEqual({
    isOk: true,
    value: 5,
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

test("executeTuff('let a = [1]; let b = a; a[0]') => Err (a moved binding is dead: the read is the use-after-move defect)", () => {
  const result = executeTuff("let a = [1]; let b = a; a[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("moved");
  }
});

test("executeTuff('let a = [1]; let b = a; b[0]') => 1 (the destination owns the moved array)", () => {
  expect(executeTuff("let a = [1]; let b = a; b[0]")).toEqual({
    isOk: true,
    value: 1,
  });
});

test("executeTuff('let mut a = [1]; let b = a; a = [2]; a[0]') => 2 (reassignment revives a moved binding)", () => {
  expect(executeTuff("let mut a = [1]; let b = a; a = [2]; a[0]")).toEqual({
    isOk: true,
    value: 2,
  });
});

test("executeTuff('struct A { x : I32 } let v = A { x : 3 }; let w = v; v.x') => Err (structs move too)", () => {
  const result = executeTuff(
    "struct A { x : I32 } let v = A { x : 3 }; let w = v; v.x"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('fn f(x : [I32; 1]) => x[0]; let a = [1]; f(a); a[0]') => Err (call passing moves the argument)", () => {
  const result = executeTuff(
    "fn f(x : [I32; 1]) => x[0]; let a = [1]; f(a); a[0]"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('let mut b = [0]; let a = [1]; b = a; a[0]') => Err (assignment moves the source into the target)", () => {
  const result = executeTuff("let mut b = [0]; let a = [1]; b = a; a[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('let a = [1]; let b = a; let c = b; b[0]') => Err (the move's kind metadata carries to the next hop)", () => {
  const result = executeTuff("let a = [1]; let b = a; let c = b; b[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('let s = \"x\"; let t = s; s.length') => 1 (strings alias: they do not move)", () => {
  expect(executeTuff('let s = "x"; let t = s; s.length')).toEqual({
    isOk: true,
    value: 1,
  });
});

test("executeTuff('let a = [1]; let b = a; let c = a; 0') => Err (a moved binding cannot feed another transfer)", () => {
  const result = executeTuff("let a = [1]; let b = a; let c = a; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('let a = [1]; let r = &a; let b = a; r[0]') => Err (a borrowed binding cannot move: the borrow would read moved storage)", () => {
  const result = executeTuff("let a = [1]; let r = &a; let b = a; r[0]");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('fn g(x : [I32; 1]) => x[0]; let a = [1]; let r = &a; g(a); 0') => Err (a call argument that a live borrow names cannot move)", () => {
  const result = executeTuff(
    "fn g(x : [I32; 1]) => x[0]; let a = [1]; let r = &a; g(a); 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test("executeTuff('let a = [1]; { let r = &a; } let b = a; b[0]') => 1 (a borrow dies with its block: the later move is free)", () => {
  expect(
    executeTuff("let a = [1]; { let r = &a; } let b = a; b[0]")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)") => 7 (the spec case)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("fn add(first : I32, second : I32) : I32 => { let x = first + second; x }; add(3, 4)") => 7 (a block body)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) : I32 => { let x = first + second; x }; add(3, 4)"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("fn factorial(n : I32) : I32 => if (n <= 1) { 1 } else { n * factorial(n - 1) }; factorial(5)") => 120 (recursion)', () => {
  expect(
    executeTuff(
      "fn factorial(n : I32) : I32 => if (n <= 1) { 1 } else { n * factorial(n - 1) }; factorial(5)"
    )
  ).toEqual({ isOk: true, value: 120 });
});

test('executeTuff("fn isEven(n : I32) : Bool => if (n == 0) { true } else { isOdd(n - 1) }; fn isOdd(n : I32) : Bool => if (n == 0) { false } else { isEven(n - 1) }; isEven(4)") => 1 (mutual recursion)', () => {
  expect(
    executeTuff(
      "fn isEven(n : I32) : Bool => if (n == 0) { true } else { isOdd(n - 1) }; fn isOdd(n : I32) : Bool => if (n == 0) { false } else { isEven(n - 1) }; isEven(4)"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("fn helper() : I32 => 42; fn main() : I32 => helper(); main()") => 42 (hoisting: call before declaration)', () => {
  expect(
    executeTuff(
      "fn helper() : I32 => 42; fn main() : I32 => helper(); main()"
    )
  ).toEqual({ isOk: true, value: 42 });
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; add(3, 4)") => 7 (optional return type defaults to Int)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) => first + second; add(3, 4)"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("fn get() => [1, 2]; get() is [I32; 2]") => 1 (inferred array return type)', () => {
  expect(executeTuff("fn get() => [1, 2]; get() is [I32; 2]")).toEqual({
    isOk: true,
    value: 1,
  });
});

test('executeTuff("fn g() => 5; let x : I32 = g(); x") => 5 (the inferred return type types the call)', () => {
  expect(executeTuff("fn g() => 5; let x : I32 = g(); x")).toEqual({
    isOk: true,
    value: 5,
  });
});

test('executeTuff("fn add(first : I32, second : I32) : I32 => first + second; add(3, 4, 5)") => Err (arity mismatch)', () => {
  const result = executeTuff(
    "fn add(first : I32, second : I32) : I32 => first + second; add(3, 4, 5)"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("fn add(first : I32, second : I32) : I32 => first + second; add(100U8, 2)") => Err (argument type mismatch)', () => {
  const result = executeTuff(
    "fn add(first : I32, second : I32) : I32 => first + second; add(100U8, 2)"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("fn f() : I32 => 100U8; f()") => Err (return type mismatch)', () => {
  const result = executeTuff("fn f() : I32 => 100U8; f()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; let func : (I32, I32) => I32 = add; func(3, 4)") => 7 (the spec case: a function value through an annotated binding)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) => first + second; let func : (I32, I32) => I32 = add; func(3, 4)"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; let f = add; f(3, 4)") => 7 (a function value needs no annotation)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) => first + second; let f = add; f(3, 4)"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; let func : (I32, I32) => I32 = add; func(3, 4, 5)") => Err (a call through a function value is checked like a direct call)', () => {
  const result = executeTuff(
    "fn add(first : I32, second : I32) => first + second; let func : (I32, I32) => I32 = add; func(3, 4, 5)"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; let func : (I32, I32) => U8 = add; 0") => Err (a function-type annotation checks the signature)', () => {
  const result = executeTuff(
    "fn add(first : I32, second : I32) => first + second; let func : (I32, I32) => U8 = add; 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; let func : (Int, Int) => Int = add; func(3, 4)") => 7 (Int in a function type accepts any integer name)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) => first + second; let func : (Int, Int) => Int = add; func(3, 4)"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("fn add(first : I32, second : I32) => first + second; add is (I32, I32) => I32") => 1 (is checks a function type at runtime)', () => {
  expect(
    executeTuff(
      "fn add(first : I32, second : I32) => first + second; add is (I32, I32) => I32"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("fn double(x : I32) => x + x; fn apply(f : (I32) => I32, x : I32) => f(x); apply(double, 3)") => 6 (a function-typed parameter calls through)', () => {
  expect(
    executeTuff(
      "fn double(x : I32) => x + x; fn apply(f : (I32) => I32, x : I32) => f(x); apply(double, 3)"
    )
  ).toEqual({ isOk: true, value: 6 });
});

test('executeTuff("fn f1() => 100U8; fn f2() => 300I32; let mut g = f1; g = f2; g() is U8") => 0 (a reassigned function value carries the new function)', () => {
  expect(
    executeTuff(
      "fn f1() => 100U8; fn f2() => 300I32; let mut g = f1; g = f2; g() is U8"
    )
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 };  pt.x + pt.y") => 7 (the spec case)', () => {
  expect(
    executeTuff(
      "struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 };  pt.x + pt.y"
    )
  ).toEqual({ isOk: true, value: 7 });
});

test('executeTuff("Foo { x : 1 }") => Err (unknown struct)', () => {
  const result = executeTuff("Foo { x : 1 }");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct Point { x : I32, y : I32 } let p = Point { x : 3 }; 1") => Err (a literal must initialize every declared field)', () => {
  const result = executeTuff(
    "struct Point { x : I32, y : I32 } let p = Point { x : 3 }; 1"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct Point { x : I32 } let p = Point { x : true }; 1") => Err (a field value must satisfy its declared type)', () => {
  const result = executeTuff(
    "struct Point { x : I32 } let p = Point { x : true }; 1"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct A { x : I32 } fn make() : A => A { x : 1 }; let p = make(); let q : A = p; q.x") => 1 (struct-ness flows through a call-initialized binding)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } fn make() : A => A { x : 1 }; let p = make(); let q : A = p; q.x"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct A { x : I32 } let mut p = A { x : 1 }; let r = &p; let s : A = *r; s.x") => 1 (struct-ness flows through a dereference)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } let mut p = A { x : 1 }; let r = &p; let s : A = *r; s.x"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct A { x : I32 } let s : A = if (true) A { x : 1 } else A { x : 2 }; s.x") => 1 (a struct annotation accepts a branch)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } let s : A = if (true) A { x : 1 } else A { x : 2 }; s.x"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct A { x : I32 } struct B { y : I32 } let a = A { x : 1 }; a is B") => 0 (is does not confuse structs)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } struct B { y : I32 } let a = A { x : 1 }; a is B"
    )
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("struct A { x : I32 } fn make() : A => A { x : 1 }; make() is A") => 1 (a call result carries its struct brand)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } fn make() : A => A { x : 1 }; make() is A"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct A { x : I32 } let pt = A { x : 3 }; &pt is A") => 0 (a reference box is not a struct)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } let pt = A { x : 3 }; &pt is A"
    )
  ).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("struct S { x : I32, x : Bool } 1") => Err (a field name is declared once per struct)', () => {
  const result = executeTuff("struct S { x : I32, x : Bool } 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct A { x : I32 } let a = A { x : 1 }; a.z") => Err (a member access must name a declared field)', () => {
  const result = executeTuff("struct A { x : I32 } let a = A { x : 1 }; a.z");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct A { x : I32 } let a = A { x : 1 }; a.x") => 1 (member access reads a declared field)', () => {
  expect(
    executeTuff("struct A { x : I32 } let a = A { x : 1 }; a.x")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct P { x : I32 } struct P { y : I32 } 1") => Err (a struct name is declared once per program)', () => {
  const result = executeTuff("struct P { x : I32 } struct P { y : I32 } 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("let p = P { x : 1 }; struct P { x : I32 } p.x") => 1 (struct names hoist program-wide)', () => {
  expect(
    executeTuff("let p = P { x : 1 }; struct P { x : I32 } p.x")
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct Wrapper { x : I32 } let mut foo = Wrapper { x : 3 } foo.x = 4; foo.x") => Err (the spec case: a field is assignable only when declared mut)', () => {
  const result = executeTuff("struct Wrapper { x : I32 } let mut foo = Wrapper { x : 3 } foo.x = 4; foo.x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct Wrapper { mut x : I32 } let mut foo = Wrapper { x : 3 } foo.x = 4; foo.x") => 4 (the spec case: a mut field of a let mut value is assignable)', () => {
  expect(
    executeTuff("struct Wrapper { mut x : I32 } let mut foo = Wrapper { x : 3 } foo.x = 4; foo.x")
  ).toEqual({ isOk: true, value: 4 });
});

test('executeTuff("struct Wrapper { mut x : I32 } let foo = Wrapper { x : 3 } foo.x = 4; foo.x") => Err (the variable holding the struct must be let mut)', () => {
  const result = executeTuff("struct Wrapper { mut x : I32 } let foo = Wrapper { x : 3 } foo.x = 4; foo.x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct A { mut x : I32 } fn make() : A => A { x : 1 }; let mut a = A { x : 0 }; a = make(); a.x = 5; a.x") => 5 (a whole-struct assignment carries its struct)', () => {
  expect(
    executeTuff(
      "struct A { mut x : I32 } fn make() : A => A { x : 1 }; let mut a = A { x : 0 }; a = make(); a.x = 5; a.x"
    )
  ).toEqual({ isOk: true, value: 5 });
});

test('executeTuff("struct A { x : I32 } fn make() : A => A { x : 1 }; let mut p = A { x : 0 }; p = make(); let q : A = p; q.x") => 1 (a reassigned binding keeps its struct for annotations)', () => {
  expect(
    executeTuff(
      "struct A { x : I32 } fn make() : A => A { x : 1 }; let mut p = A { x : 0 }; p = make(); let q : A = p; q.x"
    )
  ).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("struct Inner { v : I32 } struct Outer { i : Inner } let o = Outer { i : Inner { v : 1 } }; o.i.z") => Err (a nested member access must name a declared field)', () => {
  const result = executeTuff(
    "struct Inner { v : I32 } struct Outer { i : Inner } let o = Outer { i : Inner { v : 1 } }; o.i.z"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct Inner { mut v : I32 } struct Outer { i : Inner } let o = Outer { i : Inner { v : 1 } }; let mut c = o.i; c.v = 2; c.v") => 2 (struct-ness resolves through a field read)', () => {
  expect(
    executeTuff(
      "struct Inner { mut v : I32 } struct Outer { i : Inner } let o = Outer { i : Inner { v : 1 } }; let mut c = o.i; c.v = 2; c.v"
    )
  ).toEqual({ isOk: true, value: 2 });
});

test('executeTuff("struct A { mut x : I32 } let mut a = A { x : 1 }; a.x = true; 1") => Err (the assigned value must satisfy the field type)', () => {
  const result = executeTuff("struct A { mut x : I32 } let mut a = A { x : 1 }; a.x = true; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct A { mut x : I32 } let mut a = A { x : 1 }; a.z = 4; 1") => Err (assigning to an unknown field)', () => {
  const result = executeTuff("struct A { mut x : I32 } let mut a = A { x : 1 }; a.z = 4; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff("struct A { mut x : I32 } let mut n = 5; n.x = 4; 1") => Err (assigning to a field of a non-struct value)', () => {
  const result = executeTuff("struct A { mut x : I32 } let mut n = 5; n.x = 4; 1");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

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

test('executeTuff(\'let foo = "test"; foo.length\') => 4 (the spec case)', () => {
  expect(executeTuff('let foo = "test"; foo.length')).toEqual({
    isOk: true,
    value: 4,
  });
});

test('executeTuff(\'let foo = "a\\nb"; foo.length\') => 3 (escape sequences)', () => {
  expect(executeTuff('let foo = "a\\nb"; foo.length')).toEqual({
    isOk: true,
    value: 3,
  });
});

test('executeTuff(\'let foo = "test"; foo.bar\') => Err (a string has only the length member)', () => {
  const result = executeTuff('let foo = "test"; foo.bar');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'"a" + 1\') => Err (arithmetic requires numbers)', () => {
  const result = executeTuff('"a" + 1');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'let s = "a\\qb"; s.length\') => Err (an unknown escape)', () => {
  const result = executeTuff('let s = "a\\qb"; s.length');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.message).toContain("unknown escape");
});

test('executeTuff(\'let s = "abc\') => Err (an unclosed literal)', () => {
  const result = executeTuff('let s = "abc');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.message).toContain("not closed");
});

test('executeTuff(\'let s = "a\\\\b"; s.length\') => 3 (the backslash escape)', () => {
  expect(executeTuff('let s = "a\\\\b"; s.length')).toEqual({ isOk: true, value: 3 });
});

test('executeTuff(\'let s = "a\\"b"; s.length\') => 3 (the quote escape)', () => {
  expect(executeTuff('let s = "a\\"b"; s.length')).toEqual({ isOk: true, value: 3 });
});

test('executeTuff(\'"".length\') => 0 (the empty string)', () => {
  expect(executeTuff('"".length')).toEqual({ isOk: true, value: 0 });
});

test('executeTuff(\'"a" == 1\') => Err (equality requires matching kinds)', () => {
  const result = executeTuff('"a" == 1');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'if ("a") 1 else 2\') => Err (a condition must be boolean)', () => {
  const result = executeTuff('if ("a") 1 else 2');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'if (true) "a" else 1\') => Err (if branches share one kind)', () => {
  const result = executeTuff('if (true) "a" else 1');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'let mut s = 1; s = "a"; s.length\') => 1 (string-ness follows assignment)', () => {
  expect(executeTuff('let mut s = 1; s = "a"; s.length')).toEqual({ isOk: true, value: 1 });
});

test('executeTuff(\'let mut arr = ["a"]; arr[0] = 1; 0\') => Err (elements match the array kind)', () => {
  const result = executeTuff('let mut arr = ["a"]; arr[0] = 1; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'match ("a") { case 1 => 2; case _ => 3; }\') => Err (a pattern shares the scrutinee kind)', () => {
  const result = executeTuff('match ("a") { case 1 => 2; case _ => 3; }');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'"test"\') => Err (a string is never a valid exit code)', () => {
  const result = executeTuff('"test"');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});

test('executeTuff(\'let s = { "a" }; s.bogus\') => Err (string-ness survives a block)', () => {
  const result = executeTuff('let s = { "a" }; s.bogus');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});

test('executeTuff(\'let s = "a"; match (s) { case "a" => 1; case _ => 2; }\') => 1 (a string pattern)', () => {
  expect(executeTuff('let s = "a"; match (s) { case "a" => 1; case _ => 2; }')).toEqual({
    isOk: true,
    value: 1,
  });
});