import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test("executeTuff('\"test\" is *Str') => 1", () => {
  expect(executeTuff('"test" is *Str')).toEqual({ isOk: true, value: 1 });
});
test("executeTuff('\"test\" is [Str; 4]') => 0 (a string is not an array of Strs)", () => {
  expect(executeTuff('"test" is [Str; 4]')).toEqual({ isOk: true, value: 0 });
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
test("executeTuff('[\"a\", \"b\", \"c\", \"d\"] is [Str; 4]') => 1 (the bracket array checks its elements)", () => {
  expect(executeTuff('["a", "b", "c", "d"] is [Str; 4]')).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('let a = [\"x\", \"y\", \"z\"]; &a is *[Str; 3]') => 1 (the pointee carries the bracket array)", () => {
  expect(
    executeTuff('let a = ["x", "y", "z"]; &a is *[Str; 3]')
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
test("executeTuff('let a = [\"x\", \"y\", \"z\"]; let ptr : *[Str; 3] = &a; ptr[0].length') => 1 (*[Str; 3] points at an array of Strs)", () => {
  expect(
    executeTuff(
      'let a = ["x", "y", "z"]; let ptr : *[Str; 3] = &a; ptr[0].length'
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
test('executeTuff(\'let str : *global Str[4] = "test"; str.length\') => 4 (the spec case: *global binds the literal directly)', () => {
  expect(
    executeTuff('let str : *global Str[4] = "test"; str.length')
  ).toEqual({ isOk: true, value: 4 });
});
test('executeTuff(\'let s : Str[2] = "hi"; s.length\') => 2 (a pinned string accepts its own length)', () => {
  expect(executeTuff('let s : Str[2] = "hi"; s.length')).toEqual({
    isOk: true,
    value: 2,
  });
});
test('executeTuff(\'let s : Str[4] = "hi"; 0\') => Err (a pinned string rejects a literal of another length)', () => {
  const result = executeTuff('let s : Str[4] = "hi"; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'let s : Str[4] = 1; 0\') => Err (a pinned string rejects non-strings)', () => {
  const result = executeTuff("let s : Str[4] = 1; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'let p : *Str[3] = &"test"; 0\') => Err (a pinned-string pointee rejects a literal of another length)', () => {
  const result = executeTuff('let p : *Str[3] = &"test"; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'"test" is Str[4]\') => 1 (a pinned string checks the exact character count)', () => {
  expect(executeTuff('"test" is Str[4]')).toEqual({ isOk: true, value: 1 });
});
test('executeTuff(\'"hi" is Str[4]\') => 0 (a string of another length fails the pinned is check)', () => {
  expect(executeTuff('"hi" is Str[4]')).toEqual({ isOk: true, value: 0 });
});
test('executeTuff(\'let str : *global Str[4] = "test"; str is *global Str[4]\') => 1 (the global qualifier erases in the is check)', () => {
  expect(
    executeTuff('let str : *global Str[4] = "test"; str is *global Str[4]')
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff(\'fn f(x : *global Str[4]) => x.length; f("test")\') => 4 (a pinned string in a fn signature emits its string form)', () => {
  expect(
    executeTuff('fn f(x : *global Str[4]) => x.length; f("test")')
  ).toEqual({ isOk: true, value: 4 });
});
test('executeTuff(\'struct S { g : Str[4] } let s = S { g : "test" }; s.g + 1; 0\') => Err (the kind rules see a pinned field\'s stamp as the string kind)', () => {
  const result = executeTuff('struct S { g : Str[4] } let s = S { g : "test" }; s.g + 1; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
