import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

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
test('executeTuff("fn Outer() : Bool => { this is Outer } Outer()") => 1 (the member-exposure is check asks whether the view exposes the name)', () => {
  expect(
    executeTuff("fn Outer() : Bool => { this is Outer } Outer()")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("struct Outer { x : I32 } fn Outer() => 1; this is Outer") => 0 (a struct name keeps priority: the view is not a branded struct)', () => {
  expect(
    executeTuff("struct Outer { x : I32 } fn Outer() => 1; this is Outer")
  ).toEqual({ isOk: true, value: 0 });
});
