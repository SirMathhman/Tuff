import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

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
test('executeTuff("struct Box<T> { value : T } let b = Box<I32> { value : 5 }; b.value") => 5 (a generic struct literal instantiates its type parameter from its type arguments, and the read of the erased value passes through)', () => {
  expect(
    executeTuff(
      "struct Box<T> { value : T } let b = Box<I32> { value : 5 }; b.value"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("struct Box<T> { value : T } let b = Box { value : 5 }; let y : I32 = b.value; y") => 5 (a generic struct literal without type arguments infers the parameter from its field initializer, and the instantiated field type tags the member read so an integer annotation accepts it)', () => {
  expect(
    executeTuff(
      "struct Box<T> { value : T } let b = Box { value : 5 }; let y : I32 = b.value; y"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("struct P { x : I32 } let p = P { x : 3 }; let y : I32 = p.x; y") => 3 (a field read of a plain struct carries the field type, so an integer annotation accepts the read)', () => {
  expect(
    executeTuff(
      "struct P { x : I32 } let p = P { x : 3 }; let y : I32 = p.x; y"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("struct P { x : I32 } P { x : 2 }.x; 2") => 2 (a discarded member read over a struct literal wraps the finished statement, which the statement-start flag alone does not reach when the brace sits at a nested leftmost position)', () => {
  expect(
    executeTuff("struct P { x : I32 } P { x : 2 }.x; 2")
  ).toEqual({ isOk: true, value: 2 });
});
test('executeTuff("struct P { x : I32 } let p = P { x : 7; }; p.x") => 7 (a struct literal takes the optional trailing semicolon before its closing brace, the freedom statements already have)', () => {
  expect(
    executeTuff("struct P { x : I32 } let p = P { x : 7; }; p.x")
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<I32>") => 1 (an is-check target carries type arguments, and the compile-time gate passes when the operand\'s instantiation matches)', () => {
  expect(
    executeTuff("struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<I32>")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<Str>") => Err (the gate rejects a target argument the operand\'s instantiation does not carry)', () => {
  const result = executeTuff(
    "struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<Str>"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<Int>") => 1 (the gate reads the arguments with the Int rule the annotations use: an I32 instantiation satisfies an Int argument)', () => {
  expect(
    executeTuff("struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<Int>")
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<I32, I32>") => Err (the gate counts the target\'s arguments against the struct declaration)', () => {
  const result = executeTuff(
    "struct P<T> { x : T } let p = P<I32> { x : 1 }; p is P<I32, I32>"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P<T> { x : T } 1 is P<I32>") => 0 (an operand carrying no instantiation falls back to erasure: the check compiles and the brand decides)', () => {
  expect(
    executeTuff("struct P<T> { x : T } 1 is P<I32>")
  ).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("struct P<T> { x : T } let x : P<I32> = P<I32> { x : 1 }; x.x") => 1 (an annotation carries type arguments through the type grammar)', () => {
  expect(
    executeTuff("struct P<T> { x : T } let x : P<I32> = P<I32> { x : 1 }; x.x")
  ).toEqual({ isOk: true, value: 1 });
});
