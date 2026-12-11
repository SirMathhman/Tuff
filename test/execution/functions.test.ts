import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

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
test('executeTuff("fn foo() => { out let bar = 1; this } foo().bar") => 1 (a body declaring out bindings returns a record of them)', () => {
  expect(
    executeTuff("fn foo() => { out let bar = 1; this } foo().bar")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("fn foo() => { out fn get() => 1; this } foo().get()") => 1 (an out function is a callable member of the record)', () => {
  expect(
    executeTuff("fn foo() => { out fn get() => 1; this } foo().get()")
  ).toEqual({ isOk: true, value: 1 });
});
test("executeTuff('out let x = 1; x') => Err (out let is a parse error outside a function body)", () => {
  const result = executeTuff("out let x = 1; x");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('fn foo() => { let x = 1; { out let y = 2; y } } foo()') => Err (out let is rejected inside a nested block of a function body)", () => {
  const result = executeTuff("fn foo() => { let x = 1; { out let y = 2; y } } foo()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test("executeTuff('fn foo() : I32 => { out let bar = 1; bar } foo()') => Err (a return annotation on an out body names a record no type can satisfy)", () => {
  const result = executeTuff("fn foo() : I32 => { out let bar = 1; bar } foo()");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("annotates the return type");
  }
});
test("executeTuff('let x = 1; fn get() => x; get()') => 1 (a function reads the top-level let declared before it)", () => {
  expect(executeTuff("let x = 1; fn get() => x; get()")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("executeTuff('fn Counter() => { let mut counter = 0; out fn get() => counter; this } Counter().get()') => 0 (an out fn member reads the enclosing block's let mut through the closure)", () => {
  expect(
    executeTuff(
      "fn Counter() => { let mut counter = 0; out fn get() => counter; this } Counter().get()"
    )
  ).toEqual({ isOk: true, value: 0 });
});
test("executeTuff('let mut counter = 0; fn add() : Void => { counter += 1; } add(); counter') => 1 (a Void return promises no value: the body runs for its effect and the call is a statement)", () => {
  expect(
    executeTuff(
      "let mut counter = 0; fn add() : Void => { counter += 1; } add(); counter"
    )
  ).toEqual({ isOk: true, value: 1 });
});
test("executeTuff('let v : Void = 1; 0') => Err (Void is not a type name outside a return annotation)", () => {
  const result = executeTuff("let v : Void = 1; 0");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("unknown struct");
  }
});
test("executeTuff('fn Counter() => { let mut amount = 1; out fn add() : Void => { amount += 2; } out fn getAmount() => amount; this } let mut counter = Counter(); counter.add(); counter.getAmount()') => 3 (a Void-annotated out fn member mutates the enclosing let through its closure)", () => {
  expect(
    executeTuff(
      "fn Counter() => { let mut amount = 1; out fn add() : Void => { amount += 2; } out fn getAmount() => amount; this } let mut counter = Counter(); counter.add(); counter.getAmount()"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test("executeTuff('fn Outer() => { out let x = 5; out fn Inner() : Outer => Outer.this; this } Outer().Inner().x') => 5 (X.this inside X's out fn member reads X's record, and the record-return annotation promises it)", () => {
  expect(
    executeTuff(
      "fn Outer() => { out let x = 5; out fn Inner() : Outer => Outer.this; this } Outer().Inner().x"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test("executeTuff('fn Counter() => { let mut amount = 1; out fn add() : Counter => { amount += 2; Counter.this } out fn getAmount() => amount; this } Counter().add().add().getAmount()') => 5 (a record-annotated member mutates the enclosing let mut through its closure and returns the record, chaining fluent calls)", () => {
  expect(
    executeTuff(
      "fn Counter() => { let mut amount = 1; out fn add() : Counter => { amount += 2; Counter.this } out fn getAmount() => amount; this } Counter().add().add().getAmount()"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test("executeTuff('fn pass<T>(value : T) => value; pass<I32>(100)') => 100 (a generic call instantiates its type parameter, checks the argument against it, and the erased function passes the value through)", () => {
  expect(
    executeTuff("fn pass<T>(value : T) => value; pass<I32>(100)")
  ).toEqual({ isOk: true, value: 100 });
});
