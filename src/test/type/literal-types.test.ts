import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test('executeTuff(\'let x : "foo" = "foo"; x.length\') => 3 (the spec: a string literal type pins the string, and the value is a string)', () => {
  expect(executeTuff('let x : "foo" = "foo"; x.length')).toEqual({
    isOk: true,
    value: 3,
  });
});
test('executeTuff(\'let x : "foo" = "bar"; 0\') => Err (the pin admits one value)', () => {
  const result = executeTuff('let x : "foo" = "bar"; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'let s = "foo"; let x : "foo" = s; 0\') => Err (only the literal itself satisfies the pin)', () => {
  const result = executeTuff('let s = "foo"; let x : "foo" = s; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'let x : "foo" = "foo"; x = "bar"; 0\') => Err (an assignment is pinned like the declaration)', () => {
  const result = executeTuff('let x : "foo" = "foo"; x = "bar"; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff(\"let x : 3 = 3; x + 1\") => 4 (a number pin: the value stays a number for the kind rules)", () => {
  expect(executeTuff("let x : 3 = 3; x + 1")).toEqual({ isOk: true, value: 4 });
});
test("executeTuff(\"let x : 3 = 4; 0\") => Err", () => {
  const result = executeTuff("let x : 3 = 4; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff(\"let x : true = true; x\") => 1 (a boolean pin; the result maps to the exit code like any other)", () => {
  expect(executeTuff("let x : true = true; x")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff(\"let x : 'c' = 'c'; x\") => 99 (a character pin is its code point, the value a character literal evaluates to)", () => {
  expect(executeTuff("let x : 'c' = 'c'; x")).toEqual({
    isOk: true,
    value: 99,
  });
});
test('executeTuff(\'fn f(x : "foo") => x.length; f("foo")\') => 3 (the parameter position: the argument is the literal itself)', () => {
  expect(
    executeTuff('fn f(x : "foo") => x.length; f("foo")')
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff(\'fn f(x : "foo") => x; f("bar")\') => Err', () => {
  const result = executeTuff('fn f(x : "foo") => x; f("bar")');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff(\"fn f(x : 3) => x + 1; f(3)\") => 4 (the numeric family reaches parameters like strings)", () => {
  expect(executeTuff("fn f(x : 3) => x + 1; f(3)")).toEqual({
    isOk: true,
    value: 4,
  });
});
test('executeTuff(\'fn f() : "foo" => "foo"; f().length\') => 3 (the return position)', () => {
  expect(
    executeTuff('fn f() : "foo" => "foo"; f().length')
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff(\'fn f() : "foo" => "bar"; 0\') => Err', () => {
  const result = executeTuff('fn f() : "foo" => "bar"; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff(\"fn f() : 3 => 3; f() + 1\") => 4 (a call sees the pin's kind and tag like its base name)", () => {
  expect(executeTuff("fn f() : 3 => 3; f() + 1")).toEqual({
    isOk: true,
    value: 4,
  });
});
test('executeTuff(\'let s = "foo"; s is "foo"\') => 1 (an is against a literal type is the value equality)', () => {
  expect(executeTuff('let s = "foo"; s is "foo"')).toEqual({
    isOk: true,
    value: 1,
  });
});
test('executeTuff(\'let s = "foo"; s is "bar"\') => 0 (a failed equality is a value, not an error)', () => {
  expect(executeTuff('let s = "foo"; s is "bar"')).toEqual({
    isOk: true,
    value: 0,
  });
});
test("executeTuff(\"5 is 5\") => 1", () => {
  expect(executeTuff("5 is 5")).toEqual({ isOk: true, value: 1 });
});
test('executeTuff(\'let x : "foo" = "foo"; let y : Str = x; y.length\') => 3 (a pinned string is a string: Str accepts it)', () => {
  expect(
    executeTuff('let x : "foo" = "foo"; let y : Str = x; y.length')
  ).toEqual({ isOk: true, value: 3 });
});
test("executeTuff(\"let x : 3U8 = 3; x\") => 3 (a suffixed pin adapts its plain literal like the name it mirrors)", () => {
  expect(executeTuff("let x : 3U8 = 3; x")).toEqual({ isOk: true, value: 3 });
});
test('executeTuff(\'struct S { g : "foo" } S { g : "foo" }.g.length\') => 3 (the struct field position)', () => {
  expect(
    executeTuff('struct S { g : "foo" } S { g : "foo" }.g.length')
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff(\'struct S { g : "foo" } S { g : "bar" }\') => Err', () => {
  const result = executeTuff('struct S { g : "foo" } S { g : "bar" }');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'struct Box<T> { v : T } Box<"foo"> { v : "foo" }\') => Err (a type argument must be a name, and a literal is not one)', () => {
  const result = executeTuff(
    'struct Box<T> { v : T } Box<"foo"> { v : "foo" }'
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'type Greeting = "foo"; let x : Greeting = "foo"; x.length\') => 3 (the alias position: the alias stands for the pin)', () => {
  expect(
    executeTuff('type Greeting = "foo"; let x : Greeting = "foo"; x.length')
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff(\'let x : "Int" = 5; 0\') => Err (a quoted name is its literal type — the pin admits the string "Int", not the number 5)', () => {
  const result = executeTuff('let x : "Int" = 5; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'fn g(x : "foo") => x.length; let h : ("foo") => I32 = g; h("foo")\') => 3 (a function type\'s parameter matches by pin)', () => {
  expect(
    executeTuff(
      'fn g(x : "foo") => x.length; let h : ("foo") => I32 = g; h("foo")'
    )
  ).toEqual({ isOk: true, value: 3 });
});
test("executeTuff(\"let x : 'c' = 99; x\") => 99 (the numeric family admits a number literal for a character pin)", () => {
  expect(executeTuff("let x : 'c' = 99; x")).toEqual({ isOk: true, value: 99 });
});
test("executeTuff(\"let x : 99 = 'c'; x\") => 99 (and a character literal for a number pin — a character's value is its code point)", () => {
  expect(executeTuff("let x : 99 = 'c'; x")).toEqual({ isOk: true, value: 99 });
});
test('executeTuff(\'let x : true = 1; 0\') => Err (the families stay apart: a boolean pin admits the boolean alone)', () => {
  const result = executeTuff('let x : true = 1; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff(\'let x : "5" = 5; 0\') => Err (a string pin admits strings alone, not the look-alike number)', () => {
  const result = executeTuff('let x : "5" = 5; 0');
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff(\"let x : 3U8 = 3; x is U8\") => 1 (a suffixed pin tags the binding like the integer name it mirrors)", () => {
  expect(executeTuff("let x : 3U8 = 3; x is U8")).toEqual({
    isOk: true,
    value: 1,
  });
});