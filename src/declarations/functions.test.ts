import { expect, test } from "bun:test";
import { interpretTuff } from "../index.ts";
import { ok } from "../errors.ts";
import { expectErrorKind } from "../test-support.ts";

test("interpretTuff assigning to a name declared without mut is an ImmutableAssignment error", () => {
  expectErrorKind("let x = 0; x = 1; x", "ImmutableAssignment");
});

test("interpretTuff assigning to an undeclared name is an UndefinedName error", () => {
  expectErrorKind("x = 1; x", "UndefinedName");
});

test("interpretTuff: true || undeclared is an UndefinedName error, since the right side is checked", () => {
  expectErrorKind("true || undeclared", "UndefinedName");
});

test("interpretTuff: a non-ASCII character is its code point: 'é' returns Ok(233)", () => {
  expect(interpretTuff("'é'")).toEqual(ok(233));
});

test("interpretTuff: a struct with I32 fields, built with I32 values, returns the sum of its fields", () => {
  expect(
    interpretTuff(
      "struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3I32, y : 4I32 }; pt.x + pt.y",
    ),
  ).toEqual(ok(7));
});

test("interpretTuff: a struct constructor with plain number fields gives them the I32 type", () => {
  expect(interpretTuff("struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x + pt.y")).toEqual(ok(7));
});

test("interpretTuff: a struct keeps its struct name when one of its fields is written", () => {
  expect(
    interpretTuff(
      "struct Point { mut x : I32, y : I32 } let mut p : Point = Point { x : 1I32, y : 2I32 }; p.x = 5I32; let q : Point = p; q.x",
    ),
  ).toEqual(ok(5));
});

test("interpretTuff: an anonymous record does not match a struct annotation even with the same fields", () => {
  expectErrorKind(
    "struct Point { mut x : I32, y : I32 } let mut p : Point = Point { x : 1I32, y : 2I32 }; p.x = 5I32; let q : Point = { x : 5I32, y : 2I32 }; 1",
    "TypeMismatch",
  );
});

test("interpretTuff: assigning a struct field the declaration does not mark mut is an ImmutableAssignment error", () => {
  expectErrorKind(
    "struct Point { mut x : I32, y : I32 } let mut p : Point = Point { x : 1I32, y : 2I32 }; p.y = 5I32; p.y",
    "ImmutableAssignment",
  );
});

test("interpretTuff: assigning a mut struct field through a binding that is not mut is an ImmutableAssignment error", () => {
  expectErrorKind(
    "struct P { mut x : I32 } let p : P = P { x : 1I32 }; p.x = 2I32; p.x",
    "ImmutableAssignment",
  );
});

test("interpretTuff: assigning a mut struct field through a mut binding returns the new value", () => {
  expect(
    interpretTuff(
      "struct P { mut x : I32 } let mut p : P = P { x : 1I32 }; p.x = 2I32; p.x",
    ),
  ).toEqual(ok(2));
});

test("interpretTuff: a struct constructor that leaves out a field is a MissingField error", () => {
  expectErrorKind(
    "struct Point { x : I32, y : I32 } let pt = Point { x : 3I32 }; pt.x",
    "MissingField",
  );
});

test("interpretTuff: fn add(first : I32, second : I32) : I32 => first + second; add(3I32, 4I32) returns Ok(7)", () => {
  expect(
    interpretTuff(
      "fn add(first : I32, second : I32) : I32 => first + second; add(3I32, 4I32)",
    ),
  ).toEqual(ok(7));
});

test("interpretTuff: a call with the wrong number of arguments is a TypeMismatch error", () => {
  expectErrorKind(
    "fn add(first : I32, second : I32) : I32 => first + second; add(3I32)",
    "TypeMismatch",
  );
});

test("interpretTuff: a body whose value differs from the return type is a TypeMismatch error", () => {
  expectErrorKind("fn f(first : I32) : Bool => first; f(1I32)", "TypeMismatch");
});

test("interpretTuff: a function body cannot read a name that is not its parameter", () => {
  expectErrorKind(
    "fn f(first : I32) : I32 => second; f(1I32)",
    "UndefinedName",
  );
});

test("interpretTuff: a function cannot call itself", () => {
  expectErrorKind(
    "fn f(first : I32) : I32 => f(first); f(1I32)",
    "UndefinedName",
  );
});

test("interpretTuff: a function cannot call a function declared after it", () => {
  expectErrorKind(
    "fn f(first : I32) : I32 => g(first); fn g(second : I32) : I32 => second; f(1I32)",
    "UndefinedName",
  );
});

test("interpretTuff: two functions with one name are an InvalidTerm error", () => {
  expectErrorKind(
    "fn f(first : I32) : I32 => first; fn f(second : I32) : I32 => second; f(1I32)",
    "InvalidTerm",
  );
});

test("interpretTuff: a struct type as a parameter is an InvalidTerm error", () => {
  expectErrorKind(
    "struct P { x : I32 } fn f(p : P) : I32 => 1I32; f(P { x : 1I32 })",
    "InvalidTerm",
  );
});

test("interpretTuff: a function body without a closing ';' is an InvalidTerm error", () => {
  expectErrorKind("fn f(first : I32) : I32 => first f(1I32)", "InvalidTerm");
});

test("interpretTuff: a let holding &add calls it, returning Ok(7)", () => {
  expect(
    interpretTuff(
      "fn add(first : I32, second : I32) : I32 => first + second; let foo : &(I32, I32) => I32 = &add; foo(3I32, 4I32)",
    ),
  ).toEqual(ok(7));
});

test("interpretTuff: a function value passed as a parameter is called in the body, returning Ok(7)", () => {
  expect(
    interpretTuff(
      "fn add(first : I32, second : I32) : I32 => first + second; fn apply(g : &(I32, I32) => I32, a : I32, b : I32) : I32 => g(a, b); apply(&add, 3I32, 4I32)",
    ),
  ).toEqual(ok(7));
});

test("interpretTuff: a mut function let can be reassigned to another function of the same type, returning Ok(3)", () => {
  expect(
    interpretTuff(
      "fn add(first : I32, second : I32) : I32 => first + second; fn sub(first : I32, second : I32) : I32 => first - second; let mut foo : &(I32, I32) => I32 = &add; foo = &sub; foo(5I32, 2I32)",
    ),
  ).toEqual(ok(3));
});

test("interpretTuff: a function whose signature differs from its let annotation is a TypeMismatch error", () => {
  expectErrorKind(
    "fn add(first : I32, second : I32) : I32 => first + second; let foo : &(Bool) => I32 = &add; 1",
    "TypeMismatch",
  );
});

test("interpretTuff: a function value as the program result is a TypeMismatch error", () => {
  expectErrorKind(
    "fn add(first : I32, second : I32) : I32 => first + second; &add",
    "TypeMismatch",
  );
});

test("interpretTuff: a struct with fields named decl and visible is still a record, returning Ok(1)", () => {
  expect(
    interpretTuff(
      "struct P { decl : I32, visible : I32 } let p : P = P { decl : 1I32, visible : 2I32 }; p.decl",
    ),
  ).toEqual(ok(1));
});

test("interpretTuff: &name of a name that is neither bound nor declared is an UndefinedName error", () => {
  expectErrorKind(
    "fn add(first : I32, second : I32) : I32 => first + second; &missing",
    "UndefinedName",
  );
});

test("interpretTuff: passing a function value whose signature differs from a function-typed parameter is a TypeMismatch error", () => {
  expectErrorKind(
    "fn add(first : I32, second : I32) : I32 => first + second; fn apply(g : &(Bool) => I32) : I32 => 1I32; apply(&add)",
    "TypeMismatch",
  );
});

test("interpretTuff: a let annotated with a nested function type is an InvalidTerm error", () => {
  expectErrorKind("let foo : &(&(I32) => I32) => I32 = 1I32; 1", "InvalidTerm");
});

test("interpretTuff: this.x = 1; on a binding not declared mut is an ImmutableAssignment error", () => {
  expectErrorKind("let x = 0; this.x = 1; x", "ImmutableAssignment");
});

test("interpretTuff: fn get() => { return 1; } get() returns Ok(1)", () => {
  expect(interpretTuff("fn get() => { return 1; } get()")).toEqual(ok(1));
});

test("interpretTuff: a return inside an if leaves the function before the rest of its body", () => {
  expect(interpretTuff("fn f(v : I32) : I32 => { if (v == 1I32) { return 10I32; } 20I32 } f(1I32)")).toEqual(ok(10));
});

test("interpretTuff: a return value that differs from an annotated return type is a TypeMismatch error", () => {
  expectErrorKind("fn get() : Bool => { return 1; } get()", "TypeMismatch");
});

test("interpretTuff: a return outside any function body is a ReturnOutsideFunction error", () => {
  expectErrorKind("let x = 1; return x;", "ReturnOutsideFunction");
});

test("interpretTuff: a function body that ends without a return gives 0", () => {
  expect(interpretTuff("fn f() => { let a = 1; } f()")).toEqual(ok(0));
});

test("interpretTuff: a function body that is not a block needs ';' before the next term, an InvalidTerm error", () => {
  expectErrorKind("struct P { x : I32 } fn f() => P { x : 1I32 } 1", "InvalidTerm");
});

test("interpretTuff: a function body that is not a block and ends with ';' returns Ok(1), since a function may return a struct record", () => {
  expect(interpretTuff("struct P { x : I32 } fn f() => P { x : 1I32 }; 1")).toEqual(ok(1));
});

test("interpretTuff: the Counter program returns Ok(1), since a field call changes the binding that the record's field shares", () => {
  expect(interpretTuff("fn Counter() => { let mut value = 0; fn add() => { value += 1; } this } let counter = Counter(); counter.add(); counter.value")).toEqual(ok(1));
});

test("interpretTuff: a block body with return gives Ok(1) with or without a trailing ';'", () => {
  expect(interpretTuff("fn f() => { return 1; } f()")).toEqual(ok(1));
  expect(interpretTuff("fn f() => { return 1; }; f()")).toEqual(ok(1));
});

test("interpretTuff: an unannotated function passed where a function type is expected matches its inferred result type, returning Ok(5)", () => {
  expect(interpretTuff("fn k() => 5I32; fn g(h : &() => I32) : I32 => h(); g(&k)")).toEqual(ok(5));
});

test("interpretTuff: an empty function body is an InvalidTerm error", () => {
  expectErrorKind("fn f() => {} f()", "InvalidTerm");
});

test("interpretTuff: fn doNothing() : Void => {} doNothing() returns Ok(0)", () => {
  expect(interpretTuff("fn doNothing() : Void => {} doNothing()")).toEqual(ok(0));
});

test("interpretTuff: a number returned from a Void function is a TypeMismatch error", () => {
  expectErrorKind("fn f() : Void => 1I32; f()", "TypeMismatch");
});

test("interpretTuff: using a Void result in arithmetic is a TypeMismatch error", () => {
  expectErrorKind("fn f() : Void => {} f() + 1", "TypeMismatch");
});

test("interpretTuff: let x = f(); where f returns Void is a TypeMismatch error", () => {
  expectErrorKind("fn f() : Void => {} let x = f(); x", "TypeMismatch");
});

test("interpretTuff: an array element that is a Void value is a TypeMismatch error", () => {
  expectErrorKind("fn f() : Void => {} [f()]", "TypeMismatch");
});

test("interpretTuff: let x : Void = f(); 1 is an InvalidTerm error that does not mention struct", () => {
  const result = interpretTuff("fn f() : Void => {} let x : Void = f(); 1");

  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.kind).toBe("InvalidTerm");
  expect(!result.ok && result.error.fix).not.toContain("struct");
});

test("interpretTuff: comparing two Void values is a TypeMismatch error", () => {
  expectErrorKind("fn f() : Void => {} fn g() : Void => {} f() == g()", "TypeMismatch");
});

test("interpretTuff: let mut value = 0; fn add() => { value += 1; } add(); value returns Ok(1), since a function declared among statements changes an outer mut binding", () => {
  expect(interpretTuff("let mut value = 0; fn add() => { value += 1; } add(); value")).toEqual(ok(1));
});

test("interpretTuff: a function declared among statements cannot assign an outer binding declared without mut, an ImmutableAssignment error", () => {
  expectErrorKind("let x = 0; fn f() => { x = 1; } f(); x", "ImmutableAssignment");
});

test("interpretTuff: calling a function before the statement that declares it is an UndefinedName error", () => {
  expectErrorKind("let mut x = 0; f(); fn f() => { x += 1; } x", "UndefinedName");
});

test("interpretTuff: a function declared among statements cannot call itself, an UndefinedName error", () => {
  expectErrorKind("let mut x = 0; fn f() => f(); f(); x", "UndefinedName");
});

test("interpretTuff: assigning a statement-declared function to a binding, then calling it through the binding, is a TypeMismatch error, not a stack overflow", () => {
  expectErrorKind("fn g() => 1; let mut h = &g; fn f() => h(); h = f; f()", "TypeMismatch");
});

test("interpretTuff: assigning a function declared in a block to an outer binding is a TypeMismatch error", () => {
  expectErrorKind("fn g() => 1; let mut h = &g; { let mut z = 0; fn f() => { z += 1; 7 } h = f; } h()", "TypeMismatch");
});

test("interpretTuff: binding a function declared among statements with let is a TypeMismatch error", () => {
  expectErrorKind("let mut x = 0; fn f() => { x += 1; } let k = f; 0", "TypeMismatch");
});

test("interpretTuff: a reference to a block's name stored by a function declared in that block is a ReferenceEscapes error from the static check, even when the function is never called", () => {
  expectErrorKind("let mut x = 0; let mut r = &x; { let mut z = 0; fn f() => { r = &z; } } x", "ReferenceEscapes");
});

test("interpretTuff: two Counter records keep separate values, so b.add() once then b.value returns Ok(1)", () => {
  expect(interpretTuff("fn Counter() => { let mut value = 0; fn add() => { value += 1; } this } let mut a = Counter(); a.add(); a.add(); let mut b = Counter(); b.add(); b.value")).toEqual(ok(1));
});

test("interpretTuff: reading a field of a binding moved by a whole-name use is a UseAfterMove error", () => {
  expectErrorKind("let a = [1, 2]; let r = this; let c = a; r.a[0]", "UseAfterMove");
});

test("interpretTuff: reassigning a moved array restores a read through a record built by this, returning Ok(7)", () => {
  expect(interpretTuff("let mut a = [1]; let r = this; let c = a; a = [7]; r.a[0]")).toEqual(ok(7));
});

test("interpretTuff: a field call on a nested record, outer.m.inc(1I32), returns Ok(1)", () => {
  expect(interpretTuff("fn Mk() => { fn inc(n : I32) : I32 => n; this } let outer = { m : Mk() }; outer.m.inc(1I32)")).toEqual(ok(1));
});

test("interpretTuff: a plain-number binding accepts an I32 value, so v = 2I32; v returns Ok(2)", () => {
  expect(interpretTuff("let mut v = 1; let n = 2I32; v = n; v")).toEqual(ok(2));
});

test("interpretTuff: a field call may follow a call result, so fn Mk() => { fn get() => 1; this } Mk().get() returns Ok(1)", () => {
  expect(interpretTuff("fn Mk() => { fn get() => 1; this } Mk().get()")).toEqual(ok(1));
});
