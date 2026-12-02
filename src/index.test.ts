import { expect, test } from "bun:test";
import { interpretTuff } from "./index";
import { MAX_SOURCE_LENGTH } from "./tokenize/tokenize";

test("interpretTuff interprets an integer literal", () => {
  expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("100U8") => 100', () => {
  expect(interpretTuff("100U8")).toEqual({ ok: true, value: 100 });
});

test('interpretTuff("255U8") => 255', () => {
  expect(interpretTuff("255U8")).toEqual({ ok: true, value: 255 });
});

test('interpretTuff("0U8") => 0', () => {
  expect(interpretTuff("0U8")).toEqual({ ok: true, value: 0 });
});

test('interpretTuff("-128I8") => -128', () => {
  expect(interpretTuff("-128I8")).toEqual({ ok: true, value: -128 });
});

test("interpretTuff returns an error when a signed literal exceeds its suffix range", () => {
  const result = interpretTuff("128I8");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("does not fit in I8");
});

test("interpretTuff returns an error when a negated unsigned literal is below its range", () => {
  const result = interpretTuff("-1U8");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("does not fit in U8");
});

test('interpretTuff("18446744073709551615U64") => 18446744073709551615n', () => {
  expect(interpretTuff("18446744073709551615U64")).toEqual({ ok: true, value: 18446744073709551615n });
});

test("interpretTuff returns an error when a 64-bit integer is combined with a plain integer", () => {
  const result = interpretTuff("18446744073709551615U64 + 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("plain integer and a 64-bit integer");
});

test("interpretTuff returns an error when a 64-bit integer is combined with the plain integer 0", () => {
  const result = interpretTuff("9007199254740993U64 + 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("plain integer and a 64-bit integer");
});

test("interpretTuff returns a range error when a signed literal is below its suffix range", () => {
  const result = interpretTuff("-129I8");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
  expect(result.error.what).toContain("does not fit in I8");
});

test("interpretTuff returns an error when a minus and a suffixed literal are separated by a space", () => {
  const result = interpretTuff("- 1U8");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("does not fit in U8");
});

test('interpretTuff("let x : U8 = 100U8; x") => 100', () => {
  expect(interpretTuff("let x : U8 = 100U8; x")).toEqual({ ok: true, value: 100 });
});

test("interpretTuff returns a range error when an annotated initial value does not fit its type", () => {
  const result = interpretTuff("let x : U8 = 300; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
  expect(result.error.what).toContain("does not fit in U8");
});

test("interpretTuff returns a type error when two different integer types are combined", () => {
  const result = interpretTuff("let x : U8 = 1; let y : U16 = 2; x + y");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("cannot apply '+' to U8 and U16");
});

test("interpretTuff returns a range error when a typed sum leaves its type", () => {
  const result = interpretTuff("let x : U8 = 255U8; x + 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
});

test("interpretTuff type-checks a branch that is not run", () => {
  const result = interpretTuff("let x : U8 = 1; let y : U16 = 2; if (false) { x + y } else 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("cannot apply '+' to U8 and U16");
});

test("interpretTuff returns a range error when a case pattern does not fit the subject's type", () => {
  const result = interpretTuff("let x : U8 = 1; match (x) { case 300 => 0; case _ => 1; }");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
  expect(result.error.what).toContain("does not fit in U8");
});

test("interpretTuff returns a range error for an annotated literal that does not fit, before running", () => {
  const result = interpretTuff("let x : U8 = 300; 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
  expect(result.error.where).toBe("typecheck.ts: checkLiteralFits");
});

test("interpretTuff returns a limit error when the source is longer than the cap", () => {
  const result = interpretTuff("1" + " ".repeat(MAX_SOURCE_LENGTH));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("limit");
});

test("interpretTuff returns a step-budget error when element writes copy a large array too often", () => {
  const elements = Array.from({ length: 2000 }, () => "0").join(", ");
  const result = interpretTuff(`let mut a = [${elements}]; let mut i = 0; while (i < 20000) { a[0] = 1; i = i + 1; } a[0]`);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("limit");
});

test('interpretTuff("let a : [U8; 2] = [1U8, 2U8]; a[1]") => 2', () => {
  expect(interpretTuff("let a : [U8; 2] = [1U8, 2U8]; a[1]")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff returns a type error when an annotated array has a different length", () => {
  const result = interpretTuff("let a : [U8; 3] = [1U8, 2U8]; a[0]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("[U8; 3]");
});

test("interpretTuff returns a range error when an element write does not fit the element type", () => {
  const result = interpretTuff("let mut a : [U8; 2] = [1U8, 2U8]; a[0] = 300; a[0]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
  expect(result.error.what).toContain("does not fit in U8");
});

test("interpretTuff returns a type error when array elements have different integer types", () => {
  const result = interpretTuff("let a = [1U8, 2U16]; a[0]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff returns a type error when if branches have different integer types", () => {
  const result = interpretTuff("let c = true; let x = if (c) 1U8 else 2U16; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test('interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x + pt.y") => 7', () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x + pt.y")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff keeps the deepest calls and argument nesting within the limits", () => {
  const countdown = (parens: number): string =>
    `fn d(n : I32) : I32 => if (n == 0) 0 else d(n - 1); d(${"(".repeat(parens)}255${")".repeat(parens)})`;
  expect(interpretTuff(countdown(250))).toEqual({ ok: true, value: 0 });
  const result = interpretTuff(countdown(256));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("limit");
});

test("interpretTuff makes this.NAME resolve the innermost binding, as NAME does", () => {
  expect(interpretTuff("let x = 1; { let x = 2; this.x }")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("let mut x = 1; { let mut x = 2; this.x = 3; }; this.x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = 1; this.x") => 1', () => {
  expect(interpretTuff("let x = 1; this.x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = 1; { this.x }") => 1', () => {
  expect(interpretTuff("let x = 1; { this.x }")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 1; this.x = 2; this.x") => 2', () => {
  expect(interpretTuff("let mut x = 1; this.x = 2; this.x")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("fn get() => 100; this.get()") => 100', () => {
  expect(interpretTuff("fn get() => 100; this.get()")).toEqual({ ok: true, value: 100 });
});

test('interpretTuff("fn get() => 100; this.get") is a name error that tells the user to call the function', () => {
  const result = interpretTuff("fn get() => 100; this.get");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
  expect(result.error.how).not.toContain("let");
});

test('interpretTuff("fn get() => 100; get") is a name error for a function read as a variable', () => {
  const result = interpretTuff("fn get() => 100; get");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
  expect(result.error.what).toContain("is a function");
});

test('interpretTuff("fn f(a : I32) => a; this.f") is a name error', () => {
  const result = interpretTuff("fn f(a : I32) => a; this.f");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
});

test('interpretTuff("let x = 1; this.x()") is a name error that reports an unknown function', () => {
  const result = interpretTuff("let x = 1; this.x()");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
  expect(result.error.what).toContain("unknown function");
});

test('interpretTuff("fn Foo() : Foo => { let x = 100; this } Foo().x") => 100', () => {
  expect(interpretTuff("fn Foo() : Foo => { let x = 100; this } Foo().x")).toEqual({ ok: true, value: 100 });
});

test("interpretTuff rejects a struct field that holds a reference, when a function returns the struct", () => {
  const result = interpretTuff("struct S { f : *I32 } fn mk() : S => { let y = 1; S { f : &y } }; let s = mk(); 3");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff rejects a struct field that holds a reference, when a literal builds the struct", () => {
  const result = interpretTuff("struct S { f : *I32 } let x = 1; let s = S { f : &x }; 5");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff rejects reading a parameter as a field of 'this'", () => {
  const result = interpretTuff("fn Foo(a : I32) : Foo => { this } Foo(1).a");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("has no field");
});

test('interpretTuff("struct S { a : I32 } let x = if (true) { S { a : 1 } } else { S { a : 2 } }; x.a") => 1', () => {
  expect(interpretTuff("struct S { a : I32 } let x = if (true) { S { a : 1 } } else { S { a : 2 } }; x.a")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("fn Foo(n : I32) : Foo => { struct T { b : I32 } let t = T { b : 4 }; this } Foo(1).t.b") => 4', () => {
  expect(interpretTuff("fn Foo(n : I32) : Foo => { struct T { b : I32 } let t = T { b : 4 }; this } Foo(1).t.b")).toEqual({ ok: true, value: 4 });
});

test('interpretTuff("fn Foo() : Foo => { fn get() => 100; this } Foo().get()") => 100', () => {
  expect(interpretTuff("fn Foo() : Foo => { fn get() => 100; this } Foo().get()")).toEqual({ ok: true, value: 100 });
});

test('interpretTuff("fn Foo() : Foo => { let k = 7; fn get() => k; this } let s = Foo(); s.get()") => 7', () => {
  expect(interpretTuff("fn Foo() : Foo => { let k = 7; fn get() => k; this } let s = Foo(); s.get()")).toEqual({ ok: true, value: 7 });
});

test('interpretTuff("fn Bar() : Bar => { fn g() => 2; this } fn Foo() : Foo => { let b = Bar(); this } Foo().b.g()") => 2', () => {
  expect(interpretTuff("fn Bar() : Bar => { fn g() => 2; this } fn Foo() : Foo => { let b = Bar(); this } Foo().b.g()")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff rejects a self-named body whose this values have different functions", () => {
  const result = interpretTuff("fn Foo(n : I32) : Foo => { if (n > 0) { fn a() => 1; this } else this } Foo(0).a()");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff rejects a member call with an argument the member does not take", () => {
  const result = interpretTuff("fn Foo() : Foo => { fn get() => 5; this } Foo().get(true)");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff rejects a member that writes a binding outside itself", () => {
  const result = interpretTuff("fn Foo() : Foo => { let mut n = 1; fn bump() => { n = n + 1; n }; this } 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test('interpretTuff("fn Outer() : Outer => { let x = 1; Outer.this } Outer().x") => 1', () => {
  expect(interpretTuff("fn Outer() : Outer => { let x = 1; Outer.this } Outer().x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("fn Outer() : Outer => { let x = 3; fn Inner() => Outer.this; this } Outer().x") => 3', () => {
  expect(interpretTuff("fn Outer() : Outer => { let x = 3; fn Inner() => Outer.this; this } Outer().x")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff rejects a member whose return type is only known in a later pass", () => {
  const result = interpretTuff("fn A() : A => { let flag = true; fn g() => A().flag; this }; if (false) { let b : I32 = A().g(); 0 } else 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test('interpretTuff("fn g(p : I32) => if (p == 0) { let q = 1; g.this } else g.this; g(0).p") => 0', () => {
  expect(interpretTuff("fn g(p : I32) => if (p == 0) { let q = 1; g.this } else g.this; g(0).p")).toEqual({ ok: true, value: 0 });
});

test("interpretTuff assigns a whole struct from a literal", () => {
  expect(interpretTuff("struct P { x : I32 } let mut p : P = P { x : 1 }; p = P { x : 4 }; p.x")).toEqual({ ok: true, value: 4 });
});

test("interpretTuff returns a type error when a struct is read through a reference", () => {
  const result = interpretTuff("struct P { x : I32 } let p : P = P { x : 1 }; let r = &p; r.x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff builds and passes out a struct declared in a loop body", () => {
  expect(interpretTuff("let r = loop { struct P { x : I32 } let p : P = P { x : 5 }; break p.x; }; r")).toEqual({ ok: true, value: 5 });
});

test("interpretTuff copies a struct so that writing the copy leaves the original unchanged", () => {
  expect(interpretTuff("struct P { mut x : I32 } let p : P = P { x : 1 }; let mut r : P = p; r.x = 9; p.x")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns a type error when a field is written without being declared mut", () => {
  const result = interpretTuff("struct Point { x : I32, y : I32 } let mut pt : Point = Point { x : 3, y : 4 }; pt.x = 9; pt.x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("is not mut");
});

test("interpretTuff returns a type error when a struct literal lacks a field", () => {
  const result = interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3 }; pt.x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("lacks the field");
});

test('interpretTuff("fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)") => 7', () => {
  expect(interpretTuff("fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)")).toEqual({ ok: true, value: 7 });
});

test('interpretTuff("fn fact(n : I32) : I32 => if (n == 0) 1 else n * fact(n - 1); fact(5)") => 120', () => {
  expect(interpretTuff("fn fact(n : I32) : I32 => if (n == 0) 1 else n * fact(n - 1); fact(5)")).toEqual({ ok: true, value: 120 });
});

test("interpretTuff returns a limit error when recursion is deeper than the call limit", () => {
  const result = interpretTuff("fn down(n : I32) : I32 => if (n == 0) 0 else down(n - 1); down(300)");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("limit");
});

test("interpretTuff allows 256 nested calls and reports a limit error for the 257th", () => {
  const countdown = (n: number): string => `fn d(n : I32) : I32 => if (n == 0) 0 else d(n - 1); d(${n})`;
  expect(interpretTuff(countdown(255))).toEqual({ ok: true, value: 0 });
  const result = interpretTuff(countdown(256));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("limit");
});

test("interpretTuff allows the deepest permitted calls with the deepest argument nesting", () => {
  const nested = "(".repeat(200) + "255" + ")".repeat(200);
  expect(interpretTuff(`fn d(n : I32) : I32 => if (n == 0) 0 else d(n - 1); d(${nested})`)).toEqual({ ok: true, value: 0 });
});

test("interpretTuff returns a name error when a function calls a function declared after it", () => {
  const result = interpretTuff("fn a() : I32 => b(); fn b() : I32 => 1; a()");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
  expect(result.error.what).toContain("unknown function");
});

test("interpretTuff returns a name error for an unknown variable in a function body", () => {
  const result = interpretTuff("fn f() : I32 => zzz; 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
});

test("interpretTuff returns a type error when a function body's kind does not match its return type", () => {
  const result = interpretTuff("fn f() : Bool => 1; 2");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test("interpretTuff returns a name error when a function is called before its declaration", () => {
  const result = interpretTuff("let a : I32 = one(); fn one() : I32 => 1; a");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("name");
});

test("interpretTuff returns a type error when an argument does not match its parameter", () => {
  const result = interpretTuff("fn f(x : I32) : I32 => x; f(true)");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
});

test('interpretTuff("let b = true; let r = &b; *r") => 1', () => {
  expect(interpretTuff("let b = true; let r = &b; *r")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns a type error when an array mixes a boolean and an integer", () => {
  const result = interpretTuff("let a = [true, 1]; 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("different kinds");
});

test('interpretTuff("let mut x : U8 = 5U8; let y : *mut U8 = &mut x; *y = 7U8; x") => 7', () => {
  expect(interpretTuff("let mut x : U8 = 5U8; let y : *mut U8 = &mut x; *y = 7U8; x")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff returns a type error when writing through a shared reference", () => {
  const result = interpretTuff("let x : U8 = 1U8; let y : *U8 = &x; *y = 2U8; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("type");
  expect(result.error.what).toContain("cannot assign through immutable reference");
});

test("interpretTuff returns a range error when an unannotated integer does not fit I32", () => {
  const result = interpretTuff("let x = 3000000000; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("range");
  expect(result.error.what).toContain("does not fit in I32");
});

test('interpretTuff("match (1U8) { case 1U8 => 10; case _ => 0; }") => 10', () => {
  expect(interpretTuff("match (1U8) { case 1U8 => 10; case _ => 0; }")).toEqual({ ok: true, value: 10 });
});

test("interpretTuff returns an error when a U8 suffix is separated from its integer", () => {
  expect(interpretTuff("1 U8").ok).toBe(false);
});

test("interpretTuff returns an error when a U8 literal exceeds 255", () => {
  const result = interpretTuff("256U8");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("does not fit in U8");
});

test('interpretTuff("1 + 2") => 3', () => {
  expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
});

test('interpretTuff("2 + 3 - 4") => 1', () => {
  expect(interpretTuff("2 + 3 - 4")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("2 * 3 - 4") => 2', () => {
  expect(interpretTuff("2 * 3 - 4")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("2 + 3 * 4") => 14', () => {
  expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
});

test('interpretTuff("(2 + 3) * 4") => 20', () => {
  expect(interpretTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("{ 2 + 3 } * 4") => 20', () => {
  expect(interpretTuff("{ 2 + 3 } * 4")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("{ let x = 2 + 3; x } * 4") => 20', () => {
  expect(interpretTuff("{ let x = 2 + 3; x } * 4")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("let y = { let x = 2 + 3; x } * 4; y") => 20', () => {
  expect(interpretTuff("let y = { let x = 2 + 3; x } * 4; y")).toEqual({ ok: true, value: 20 });
});

test('interpretTuff("let mut x = 0; x = 1; x") => 1', () => {
  expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; let y = &mut x; *y = 1; x") => 1', () => {
  expect(interpretTuff("let mut x = 0; let y = &mut x; *y = 1; x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = true; x") => 1', () => {
  expect(interpretTuff("let x = true; x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut b = true; b = false; b") => 0', () => {
  expect(interpretTuff("let mut b = true; b = false; b")).toEqual({ ok: true, value: 0 });
});

test('interpretTuff("let b = false; { let b = 3; b }") => 3', () => {
  expect(interpretTuff("let b = false; { let b = 3; b }")).toEqual({ ok: true, value: 3 });
});

test('interpretTuff("!false") => 1', () => {
  expect(interpretTuff("!false")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("true && false || true") => 1', () => {
  expect(interpretTuff("true && false || true")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; let b = false && { x = 1; true }; x") => 0', () => {
  expect(interpretTuff("let mut x = 0; let b = false && { x = 1; true }; x")).toEqual({ ok: true, value: 0 });
});

test('interpretTuff("7 / 2") => 3', () => {
  expect(interpretTuff("7 / 2")).toEqual({ ok: true, value: 3 });
});

test('interpretTuff("-7 / 2") => -3', () => {
  expect(interpretTuff("-7 / 2")).toEqual({ ok: true, value: -3 });
});

test('interpretTuff("-7 % 3") => -1', () => {
  expect(interpretTuff("-7 % 3")).toEqual({ ok: true, value: -1 });
});

test('interpretTuff("8 / 2 * 3") => 12', () => {
  expect(interpretTuff("8 / 2 * 3")).toEqual({ ok: true, value: 12 });
});

test('interpretTuff("0 * -1") => 0 without negative zero', () => {
  const result = interpretTuff("0 * -1");
  expect(result).toEqual({ ok: true, value: 0 });
  if (result.ok) expect(Object.is(result.value, 0)).toBe(true);
});

test('interpretTuff("-0") => 0 without negative zero', () => {
  const result = interpretTuff("-0");
  expect(result).toEqual({ ok: true, value: 0 });
  if (result.ok) expect(Object.is(result.value, 0)).toBe(true);
});

test('interpretTuff("7 % -3") => 1', () => {
  expect(interpretTuff("7 % -3")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("10 / 3 / 2") => 1', () => {
  expect(interpretTuff("10 / 3 / 2")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when taking the remainder by zero", () => {
  const result = interpretTuff("1 % 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("division by zero");
});

test("interpretTuff returns an error when dividing by zero", () => {
  const result = interpretTuff("1 / 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("division by zero");
});

test('interpretTuff("1 < 2") => 1', () => {
  expect(interpretTuff("1 < 2")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("2 >= 3") => 0', () => {
  expect(interpretTuff("2 >= 3")).toEqual({ ok: true, value: 0 });
});

test('interpretTuff("true == true") => 1', () => {
  expect(interpretTuff("true == true")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when comparing an integer with a boolean", () => {
  const result = interpretTuff("1 == true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot compare an integer with a boolean");
});

test("interpretTuff returns an error when a comparison is followed by ==", () => {
  const result = interpretTuff("1 < 2 == true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("unexpected token");
});

test("interpretTuff returns an error when ordering booleans", () => {
  const result = interpretTuff("true < false");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot apply '<' to the boolean true");
});

test("interpretTuff returns an error when comparing an integer with a boolean using !=", () => {
  const result = interpretTuff("1 != true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot compare an integer with a boolean using '!='");
});

test('interpretTuff("let mut x = 1; x == 1") => 1', () => {
  expect(interpretTuff("let mut x = 1; x == 1")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("-1 < 0") => 1', () => {
  expect(interpretTuff("-1 < 0")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("1<2") => 1', () => {
  expect(interpretTuff("1<2")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when a skipped operand compares an integer with a boolean", () => {
  const result = interpretTuff("false && 1 == true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot compare an integer with a boolean using '=='");
});

test("interpretTuff returns an error for chained comparisons", () => {
  expect(interpretTuff("1 < 2 < 3").ok).toBe(false);
});

test('interpretTuff("if (true) 1 else 2") => 1', () => {
  expect(interpretTuff("if (true) 1 else 2")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("if (false) 1 else if (true) 2 else 3") => 2', () => {
  expect(interpretTuff("if (false) 1 else if (true) 2 else 3")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("if (true) 1 else 2 + 3") => 1', () => {
  expect(interpretTuff("if (true) 1 else 2 + 3")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("if (false) 1 else 2 + 3") => 5', () => {
  expect(interpretTuff("if (false) 1 else 2 + 3")).toEqual({ ok: true, value: 5 });
});

test('interpretTuff("1 + if (true) 1 else 2") => 2', () => {
  expect(interpretTuff("1 + if (true) 1 else 2")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff returns an error when an if has no else branch", () => {
  const result = interpretTuff("if (true) 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("expected 'else'");
});

test("interpretTuff returns an error for a skipped branch that divides by zero", () => {
  const result = interpretTuff("if (true) 1 else 1 / 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("division by zero");
});

test("interpretTuff returns an error when the if condition is an integer", () => {
  const result = interpretTuff("if (1) 1 else 2");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("not a boolean");
});

test("interpretTuff returns an error when the if branches produce different kinds", () => {
  const result = interpretTuff("if (true) 1 else true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("different kinds");
});

test('interpretTuff("let mut x = 0; let y = if (false) { x = 1; 1 } else 2; x") => 0', () => {
  expect(interpretTuff("let mut x = 0; let y = if (false) { x = 1; 1 } else 2; x")).toEqual({ ok: true, value: 0 });
});

test('interpretTuff("let x = loop { break 5; }; x") => 5', () => {
  expect(interpretTuff("let x = loop { break 5; }; x")).toEqual({ ok: true, value: 5 });
});

test('interpretTuff("let mut n = 0; let r = loop { n = n + 1; let k = if (n == 2) { break n; 0 } else 0; }; n") => 2', () => {
  expect(
    interpretTuff("let mut n = 0; let r = loop { n = n + 1; let k = if (n == 2) { break n; 0 } else 0; }; n"),
  ).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("let mut i = 0; let r = loop { i = i + 1; break i; }; r") => 1', () => {
  expect(interpretTuff("let mut i = 0; let r = loop { i = i + 1; break i; }; r")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut a = 0; let r = loop { a = a + 1; let q = loop { break 1; }; let z = if (a == 9999) { break 2; 0 } else 0; }; r") => 2', () => {
  expect(
    interpretTuff(
      "let mut a = 0; let r = loop { a = a + 1; let q = loop { break 1; }; let z = if (a == 9999) { break 2; 0 } else 0; }; r",
    ),
  ).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("let r = loop { let k = if (true) { break 1; 0 } else 0; }; r") => 1', () => {
  expect(interpretTuff("let r = loop { let k = if (true) { break 1; 0 } else 0; }; r")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when a loop has no break", () => {
  const result = interpretTuff("loop { 1 }");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("loop has no break");
});

test("interpretTuff returns an error for break outside a loop", () => {
  const result = interpretTuff("break 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("'break' outside of a loop");
});

test("interpretTuff returns an error when a loop does not break within the step budget", () => {
  const result = interpretTuff("let r = loop { let k = if (false) { break 1; 0 } else 0; }; r");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("exceed the budget");
});

test("interpretTuff returns an error when nested loops together exceed the step budget", () => {
  const result = interpretTuff(
    "let mut a = 0; let r = loop { a = a + 1; let q = loop { break 1; }; let z = if (a == 60000) { break 2; 0 } else 0; }; r",
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("exceed the budget");
});

test('interpretTuff("let mut x = 0; { x = 1; } x") => 1', () => {
  expect(interpretTuff("let mut x = 0; { x = 1; } x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = 0; { let x = 1; }; x") => 0', () => {
  expect(interpretTuff("let x = 0; { let x = 1; }; x")).toEqual({ ok: true, value: 0 });
});

test('interpretTuff("let mut x = 0; { x = 1; { x = 5; } } x") => 5', () => {
  expect(interpretTuff("let mut x = 0; { x = 1; { x = 5; } } x")).toEqual({ ok: true, value: 5 });
});

test('interpretTuff("let mut x = 0; { x = 1; } 7") => 7', () => {
  expect(interpretTuff("let mut x = 0; { x = 1; } 7")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff reports a bare value in a block statement without blaming a missing '}'", () => {
  const result = interpretTuff("{ 5; }");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).not.toContain("missing '}'");
  expect(result.error.what).toContain("expected a statement or '}'");
});

test('interpretTuff("let mut x = 0; { { x = 5; } x = x + 1; } x") => 6', () => {
  expect(interpretTuff("let mut x = 0; { { x = 5; } x = x + 1; } x")).toEqual({ ok: true, value: 6 });
});

test("interpretTuff returns an error when block statements nest deeper than the limit", () => {
  const result = interpretTuff("let mut x = 0; " + "{ x = 1; ".repeat(300) + "x" + " }".repeat(300));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("nests deeper than");
});

test('interpretTuff("let mut x = 0; if (true) { x = 1; } x") => 1', () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 1; } x")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; if (false) x = 1; else x = 2; x") => 2', () => {
  expect(interpretTuff("let mut x = 0; if (false) x = 1; else x = 2; x")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("let mut n = 0; let r = loop { n = n + 1; if (n == 3) break n; }; r") => 3', () => {
  expect(interpretTuff("let mut n = 0; let r = loop { n = n + 1; if (n == 3) break n; }; r")).toEqual({
    ok: true,
    value: 3,
  });
});

test("interpretTuff returns an error when an if statement's condition is an integer", () => {
  const result = interpretTuff("let mut x = 0; if (1) x = 1; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("not a boolean");
});

test('interpretTuff("let mut x = 0; if (false) { x = 1; } else { x = 2; } x") => 2', () => {
  expect(interpretTuff("let mut x = 0; if (false) { x = 1; } else { x = 2; } x")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("let r = loop { if (true) break 4; }; r") => 4', () => {
  expect(interpretTuff("let r = loop { if (true) break 4; }; r")).toEqual({ ok: true, value: 4 });
});

test('interpretTuff("let mut x = 3; if (false) x = 1; x") => 3', () => {
  expect(interpretTuff("let mut x = 3; if (false) x = 1; x")).toEqual({ ok: true, value: 3 });
});

test('interpretTuff("if (true) { 1 } else 2") => 1', () => {
  expect(interpretTuff("if (true) { 1 } else 2")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; if (true) if (false) x = 1; else x = 2; x") => 2', () => {
  expect(interpretTuff("let mut x = 0; if (true) if (false) x = 1; else x = 2; x")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff returns an error when if statements nest deeper than the limit", () => {
  const result = interpretTuff("let mut x = 0; " + "if (true) ".repeat(300) + "x = 1; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("nests deeper than 256 levels");
});

test('interpretTuff("let mut i = 0; while (i < 3) i = i + 1; i") => 3', () => {
  expect(interpretTuff("let mut i = 0; while (i < 3) i = i + 1; i")).toEqual({ ok: true, value: 3 });
});

test('interpretTuff("let mut i = 0; while (i < 5) { i = i + 1; if (i == 2) break; } i") => 2', () => {
  expect(interpretTuff("let mut i = 0; while (i < 5) { i = i + 1; if (i == 2) break; } i")).toEqual({
    ok: true,
    value: 2,
  });
});

test('interpretTuff("let mut x = 0; while (true) { x = x + 1; if (x == 2) break; } x") => 2', () => {
  expect(interpretTuff("let mut x = 0; while (true) { x = x + 1; if (x == 2) break; } x")).toEqual({
    ok: true,
    value: 2,
  });
});

test('interpretTuff("loop { while (true) { break; } break 3; }") => 3', () => {
  expect(interpretTuff("loop { while (true) { break; } break 3; }")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff returns an error when a while break has a value", () => {
  const result = interpretTuff("while (true) break 5;");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("'break' has a value inside 'while'");
});

test("interpretTuff returns an error when a while condition is an integer", () => {
  const result = interpretTuff("let mut i = 0; while (1) i = 1; i");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("not a boolean");
});

test("interpretTuff returns an error when a break inside while has a value", () => {
  const result = interpretTuff("let mut i = 0; while (true) break 1; i");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("has a value inside 'while'");
});

test("interpretTuff returns an error when a while never ends within the step budget", () => {
  const result = interpretTuff("let mut i = 0; while (true) i = 1; i");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("exceed the budget");
});

test('interpretTuff("let a = [1, 2, 3]; a[1]") => 2', () => {
  expect(interpretTuff("let a = [1, 2, 3]; a[1]")).toEqual({ ok: true, value: 2 });
});

test('interpretTuff("let mut a = [1, 2]; a[0] = 5; a[0] + a[1]") => 7', () => {
  expect(interpretTuff("let mut a = [1, 2]; a[0] = 5; a[0] + a[1]")).toEqual({ ok: true, value: 7 });
});

test('interpretTuff("let m = [[1, 2], [3, 4]]; m[1][0]") => 3', () => {
  expect(interpretTuff("let m = [[1, 2], [3, 4]]; m[1][0]")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff returns an error when an array index is out of bounds", () => {
  const result = interpretTuff("let a = [1, 2]; a[2]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("out of bounds");
});

test("interpretTuff returns an error when array elements have different kinds", () => {
  const result = interpretTuff("let a = [1, true];");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("different kinds");
});

test("interpretTuff returns an error when an array is used as a value", () => {
  const result = interpretTuff("let a = [1]; a + 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("used as a value");
});

test("interpretTuff returns an error when an array is reassigned with another size", () => {
  const result = interpretTuff("let mut a = [1, 2]; a = [3]; a[0]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot assign an array to array");
});

test("interpretTuff returns an error when an array is reassigned with another shape", () => {
  const result = interpretTuff("let mut a = [1, 2]; a = [1, 2, 3]; 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("another shape");
});

test("interpretTuff returns an error for an out-of-bounds write in skipped code", () => {
  const result = interpretTuff("let mut a = [1]; if (false) a[5] = 1; a[0]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("out of bounds");
});

test('interpretTuff("let mut a = [0]; let mut i = 0; while (i < 3) { a[0] = a[0] + 1; i = i + 1; } a[0]") => 3', () => {
  expect(
    interpretTuff("let mut a = [0]; let mut i = 0; while (i < 3) { a[0] = a[0] + 1; i = i + 1; } a[0]"),
  ).toEqual({ ok: true, value: 3 });
});

test("interpretTuff returns an error when a nested array element is reassigned with another shape", () => {
  const result = interpretTuff("let mut a = [[1, 2]]; a[0] = [3]; 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("another shape");
});

test("interpretTuff returns an error when writing an element of an immutable array", () => {
  const result = interpretTuff("let a = [1, 2]; a[0] = 5; a[0]");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("immutable variable");
});

test("interpretTuff returns an error when an array is bound to another name", () => {
  const result = interpretTuff("let a = [1]; let b = a; 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("used as a value");
});

test("interpretTuff returns an error when applying '!' to an integer", () => {
  const result = interpretTuff("!1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot apply '!' to the integer 1");
});

test('interpretTuff("let mut x = 1; let y = &mut x; let b = false && { *y = 5; true }; x") => 1', () => {
  expect(interpretTuff("let mut x = 1; let y = &mut x; let b = false && { *y = 5; true }; x")).toEqual({
    ok: true,
    value: 1,
  });
});

test('interpretTuff("let mut x = 1; let y = &mut x; let b = true && { *y = 5; true }; x") => 5', () => {
  expect(interpretTuff("let mut x = 1; let y = &mut x; let b = true && { *y = 5; true }; x")).toEqual({
    ok: true,
    value: 5,
  });
});

test('interpretTuff("let mut x = 1; let y = &mut x; let b = true || { *y = 5; true }; x") => 1', () => {
  expect(interpretTuff("let mut x = 1; let y = &mut x; let b = true || { *y = 5; true }; x")).toEqual({
    ok: true,
    value: 1,
  });
});

test('interpretTuff("let mut x = 1; let b = false && { x = 2; true }; x") => 1', () => {
  expect(interpretTuff("let mut x = 1; let b = false && { x = 2; true }; x")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when applying '||' to an integer", () => {
  const result = interpretTuff("1 || true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot apply '||' to the integer 1");
});

test("interpretTuff returns an error for a skipped operand that applies '+' to a boolean", () => {
  const result = interpretTuff("false && 1 + true");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot apply '+' to the boolean true");
});

test('interpretTuff("true || false && false") => 1', () => {
  expect(interpretTuff("true || false && false")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when applying '+' to a boolean", () => {
  const result = interpretTuff("let x = true; x + 1");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot apply '+' to the boolean true");
});

test("interpretTuff returns an error when assigning a boolean to an integer variable", () => {
  const result = interpretTuff("let mut x = 1; x = true; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot assign a boolean to an integer variable");
});

test('interpretTuff("let x = 1; let y = &x; *y") => 1', () => {
  expect(interpretTuff("let x = 1; let y = &x; *y")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; let y = &mut x; *y = 1; *y") => 1', () => {
  expect(interpretTuff("let mut x = 0; let y = &mut x; *y = 1; *y")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let mut x = 0; let y = &mut x; *y = 1; let z = &mut x; *z = 2; *y") => 2', () => {
  expect(interpretTuff("let mut x = 0; let y = &mut x; *y = 1; let z = &mut x; *z = 2; *y")).toEqual({
    ok: true,
    value: 2,
  });
});

test('interpretTuff("let mut x = 0; { let y = &mut x; *y = 3; 0 } + x") => 3', () => {
  expect(interpretTuff("let mut x = 0; { let y = &mut x; *y = 3; 0 } + x")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff returns an error when writing through a reference made with &", () => {
  const result = interpretTuff("let x = 1; let y = &x; *y = 2; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("immutable reference");
});

test("interpretTuff returns an error when taking &mut of an immutable variable", () => {
  const result = interpretTuff("let x = 1; let y = &mut x; 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("mutable reference to immutable variable");
});

test("interpretTuff returns an error when writing through * to an integer", () => {
  const result = interpretTuff("let mut x = 0; *x = 1; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("not a reference");
});

test("interpretTuff returns an error when taking a reference to a reference", () => {
  const result = interpretTuff("let mut x = 0; let y = &mut x; let z = &mut y; 0");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("which is itself a reference");
});

test("interpretTuff returns an error when a reference is used as a value", () => {
  const result = interpretTuff("let mut x = 0; let y = &mut x; let mut z = y; z");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("used as a value");
});

test("interpretTuff returns an error when assigning an integer to a reference variable", () => {
  const result = interpretTuff("let mut x = 0; let mut y = &mut x; y = 5; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("cannot assign an integer to reference");
});

test("interpretTuff returns an error when assigning to a variable declared without mut", () => {
  const result = interpretTuff("let x = 0; x = 1; x");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain('immutable variable "x"');
});

test('interpretTuff("99999999999999999999 + 1") returns an error for integer overflow', () => {
  expect(interpretTuff("99999999999999999999 + 1").ok).toBe(false);
});

test("interpretTuff returns an error when repeated squaring leaves the safe integer range", () => {
  const squaring = "let mut x = 2; x = x * x; x = x * x; x = x * x; x = x * x; x = x * x; x = x * x; x";
  expect(interpretTuff(squaring).ok).toBe(false);
});

test("interpretTuff returns an error instead of throwing for deeply nested brackets", () => {
  const nested = "(".repeat(20000) + "1" + ")".repeat(20000);
  const result = interpretTuff(nested);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("nests deeper than");
});

test("interpretTuff returns an error with what, where, why and how for unsupported source", () => {
  const result = interpretTuff("abc");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain('"abc"');
  expect(result.error.where).toMatch(/^\w+\.ts: /);
  expect(result.error.why.length).toBeGreaterThan(0);
  expect(result.error.how.length).toBeGreaterThan(0);
});

test("interpretTuff takes the first matching case of a match expression", () => {
  expect(interpretTuff("let x = match (true) { case true => 1; case false => 2; }; x")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns an error when a match does not cover every value", () => {
  const result = interpretTuff("match (1) { case 1 => 2; }");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.what).toContain("do not cover every value");
});
