import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo }) foo else 0; result") => 100 (the spec program: a pattern is-check as an if condition binds the matched struct\'s field, and the then branch reads it)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo }) foo else 0; result"
    )
  ).toEqual({ isOk: true, value: 100 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo }) 0 else foo; result") => Err (the binding stands in the then branch\'s scope alone — reading it in the else branch is the unknown name it always was)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo }) 0 else foo; result"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } let p = P { x : 1 }; let y = p is P { x : foo }; y") => Err (an is-pattern is valid only as the entire condition of an if: a let initializer\'s pattern is a placement defect)', () => {
  const result = executeTuff(
    "struct P { x : I32 } let p = P { x : 1 }; let y = p is P { x : foo }; y"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } let p = P { x : 1 }; if (p is P { x : foo } && true) 1 else 0") => Err (a pattern inside a binary condition: the operand is-check rejects the pattern, the binding reaching nowhere)', () => {
  const result = executeTuff(
    "struct P { x : I32 } let p = P { x : 1 }; if (p is P { x : foo } && true) 1 else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } let p = P { x : 1 }; if (p is P { x : 5 }) 1 else 0") => Err (a pattern entry binds a name, not a value: a literal at the binding position is a parse defect)', () => {
  const result = executeTuff(
    "struct P { x : I32 } let p = P { x : 1 }; if (p is P { x : 5 }) 1 else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } struct Q { y : I32 } let p = P { x : 1 }; if (p is P { x : Q { y : z } }) 1 else 0") => Err (a pattern entry binds a name, not a nested pattern: the brace after the name is a parse defect guiding to the name form)', () => {
  const result = executeTuff(
    "struct P { x : I32 } struct Q { y : I32 } let p = P { x : 1 }; if (p is P { x : Q { y : z } }) 1 else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; if (temp is Int { value : foo }) 1 else 0") => Err (a pattern binds a struct declaration\'s fields: an is-pattern on a non-struct target is a defect)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; if (temp is Int { value : foo }) 1 else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; if (temp is Some<I32>{ valuee : foo }) 1 else 0") => Err (a pattern entry names a field the struct declares: an unknown field is a defect)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; if (temp is Some<I32>{ valuee : foo }) 1 else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is None<I32>{}) 1 else 0; result") => 0 (the brand decides: a None pattern against a Some value fails, and the else branch stands)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is None<I32>{}) 1 else 0; result"
    )
  ).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("struct P { a : I32, b : Str } let p = P { a : 5, b : "hi" }; if (p is P { a : x, b : s }) x else 0") => 5 (each entry binds its own field: several entries bind several names in the then branch)', () => {
  expect(
    executeTuff(
      'struct P { a : I32, b : Str } let p = P { a : 5, b : "hi" }; if (p is P { a : x, b : s }) x else 0'
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("struct Box<T> { v : T } let b = Box<I32> { v : 7 }; if (b is Box<I32> { v : x }) x else 0") => 7 (the operand\'s instantiation substitutes the field\'s type argument, and the binding carries the instantiated tag)', () => {
  expect(
    executeTuff(
      "struct Box<T> { v : T } let b = Box<I32> { v : 7 }; if (b is Box<I32> { v : x }) x else 0"
    )
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("struct Box<T> { v : T } let b = Box<I32> { v : 7 }; if (b is Box { v : x }) x else 0") => 7 (the bare generic target erases: the field still instantiates through the operand\'s carried arguments)', () => {
  expect(
    executeTuff(
      "struct Box<T> { v : T } let b = Box<I32> { v : 7 }; if (b is Box { v : x }) x else 0"
    )
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; if (temp is Option<I32>{ value : foo }) 1 else 0") => Err (a pattern on a union alias resolves to the union, which is no struct declaration — the pattern rejects it)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; if (temp is Option<I32>{ value : foo }) 1 else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct W { v : I32 } type Wrap = W; let w = W { v : 3 }; if (w is Wrap { v : x }) x else 0") => 3 (a pattern on a struct alias resolves to the struct the alias stands for, and the fields bind)', () => {
  expect(
    executeTuff(
      "struct W { v : I32 } type Wrap = W; let w = W { v : 3 }; if (w is Wrap { v : x }) x else 0"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("struct P { a : I32, b : I32 } let p = P { a : 1, b : 2 }; if (p is P { a : x, b : x }) x else 0") => Err (two entries standing on one binding name leave the then branch reading either field\'s value — a defect)', () => {
  const result = executeTuff(
    "struct P { a : I32, b : I32 } let p = P { a : 1, b : 2 }; if (p is P { a : x, b : x }) x else 0"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Box<T> { v : T } fn f(b : Box<I32>) => if (b is Box<I32> { v : x }) x else 0; f(Box<I32> { v : 9 })") => 9 (a parameter operand carries no instantiation: the field\'s type erases, the binding stands untagged, and the runtime value flows through)', () => {
  expect(
    executeTuff(
      "struct Box<T> { v : T } fn f(b : Box<I32>) => if (b is Box<I32> { v : x }) x else 0; f(Box<I32> { v : 9 })"
    )
  ).toEqual({ isOk: true, value: 9 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo }) { foo + 1 } else 0; result") => 101 (the then branch\'s block sees the binding: the block expression\'s final expression reads it)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo }) { foo + 1 } else 0; result"
    )
  ).toEqual({ isOk: true, value: 101 });
});
test('executeTuff("struct P { x : I32 } let p = P { x : 1 }; let n = 0; while (n < 3 && p is P { x : foo }) n = n + 1; n") => Err (an is-pattern is valid only as an if condition\'s entire is-check: a while condition\'s pattern is a placement defect)', () => {
  const result = executeTuff(
    "struct P { x : I32 } let p = P { x : 1 }; let n = 0; while (n < 3 && p is P { x : foo }) n = n + 1; n"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo; }) foo else 0; result") => 100 (the trailing semicolon before the closing brace is optional — the same freedom struct literals have)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = if (temp is Some<I32>{ value : foo; }) foo else 0; result"
    )
  ).toEqual({ isOk: true, value: 100 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = match (temp) { case Some<I32> { value : foo } => foo; case None<I32> => 0; }; result") => 100 (the spec program: struct cases with field bindings in a match, a bare struct case, and annotation coverage deciding exhaustiveness without a wildcard)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = match (temp) { case Some<I32> { value : foo } => foo; case None<I32> => 0; }; result"
    )
  ).toEqual({ isOk: true, value: 100 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = None<I32> { }; let result = match (temp) { case Some<I32> { value : foo } => foo; case None<I32> => 0; }; result") => 0 (the first matching case wins: a None value fails the Some brand and lands on the None case)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = None<I32> { }; let result = match (temp) { case Some<I32> { value : foo } => foo; case None<I32> => 0; }; result"
    )
  ).toEqual({ isOk: true, value: 0 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = match (temp) { case Some<I32> { value : foo } => 0; case None<I32> => foo; }; result") => Err (a case binding stands in its own body scope alone — a sibling case reads the unknown name it always was)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = match (temp) { case Some<I32> { value : foo } => 0; case None<I32> => foo; }; result"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct S { x : I32 } let s : S = S { x : 4 }; let r = match (s) { case S { x : a } => a; }; r") => 4 (a single struct annotation\'s member is covered by the case naming it: no wildcard stands required)', () => {
  expect(
    executeTuff(
      "struct S { x : I32 } let s : S = S { x : 4 }; let r = match (s) { case S { x : a } => a; }; r"
    )
  ).toEqual({ isOk: true, value: 4 });
});
test('executeTuff("struct S { x : I32 } let s = S { x : 4 }; let r = match (s) { case S { x : a } => a; }; r") => Err (a scrutinee whose annotation the checker cannot see decides nothing: the wildcard requirement stands)', () => {
  const result = executeTuff(
    "struct S { x : I32 } let s = S { x : 4 }; let r = match (s) { case S { x : a } => a; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = match (temp) { case Some<I32> { value : foo } => foo; case _ => 0; }; result") => 100 (a _ case short-circuits coverage: the struct cases stand beside it)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let result = match (temp) { case Some<I32> { value : foo } => foo; case _ => 0; }; result"
    )
  ).toEqual({ isOk: true, value: 100 });
});
test('executeTuff("struct Some<T> { value : T } let n = 5; let r = match (n) { case 5 => 10; case Some<I32> { value : v } => v; case _ => 0; }; r") => 10 (literal, struct, and wildcard cases mix: the first matching case wins)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } let n = 5; let r = match (n) { case 5 => 10; case Some<I32> { value : v } => v; case _ => 0; }; r"
    )
  ).toEqual({ isOk: true, value: 10 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let r = match (temp) { case Some<Str> { value : foo } => foo; case None<I32> => 0; case _ => 1; }; r") => Err (a case\'s type arguments gate as an is-check\'s do: the target argument the instantiation does not carry can never hold)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let r = match (temp) { case Some<Str> { value : foo } => foo; case None<I32> => 0; case _ => 1; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } let p = P { x : 1 }; let r = match (p) { case P { y : a } => a; case _ => 0; }; r") => Err (a case entry names a field the struct declares: an unknown field is a defect)', () => {
  const result = executeTuff(
    "struct P { x : I32 } let p = P { x : 1 }; let r = match (p) { case P { y : a } => a; case _ => 0; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { a : I32, b : I32 } let p = P { a : 1, b : 2 }; let r = match (p) { case P { a : x, b : x } => x; case _ => 0; }; r") => Err (two entries standing on one binding name leave the case body reading either field\'s value — a defect)', () => {
  const result = executeTuff(
    "struct P { a : I32, b : I32 } let p = P { a : 1, b : 2 }; let r = match (p) { case P { a : x, b : x } => x; case _ => 0; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct W { v : I32 } type Wrap = W; let w = W { v : 3 }; let r = match (w) { case Wrap { v : x } => x; case _ => 0; }; r") => 3 (a case on a struct alias resolves to the struct the alias stands for, and the fields bind)', () => {
  expect(
    executeTuff(
      "struct W { v : I32 } type Wrap = W; let w = W { v : 3 }; let r = match (w) { case Wrap { v : x } => x; case _ => 0; }; r"
    )
  ).toEqual({ isOk: true, value: 3 });
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Opt2 = Some<I32> | None<I32>; let o = Some<I32> { value : 6 }; let r = match (o) { case Opt2 { value : foo } => foo; case _ => 0; }; r") => Err (a case on a union alias resolves to the union, which is no struct declaration — the case rejects it)', () => {
  const result = executeTuff(
    "struct Some<T> { value : T } struct None<T> {} type Opt2 = Some<I32> | None<I32>; let o = Some<I32> { value : 6 }; let r = match (o) { case Opt2 { value : foo } => foo; case _ => 0; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } let p = P { x : 1 }; let r = match (p) { case P { x : 5 } => 1; case _ => 0; }; r") => Err (a case entry binds a name, not a value: a literal at the binding position is a parse defect)', () => {
  const result = executeTuff(
    "struct P { x : I32 } let p = P { x : 1 }; let r = match (p) { case P { x : 5 } => 1; case _ => 0; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct P { x : I32 } struct Q { y : I32 } let p = P { x : 1 }; let r = match (p) { case P { x : Q { y : z } } => 1; case _ => 0; }; r") => Err (a case entry binds a name, not a nested pattern: the brace after the name is a parse defect guiding to the name form)', () => {
  const result = executeTuff(
    "struct P { x : I32 } struct Q { y : I32 } let p = P { x : 1 }; let r = match (p) { case P { x : Q { y : z } } => 1; case _ => 0; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("let n = 5; let r = match (n) { case Int => 1; case _ => 0; }; r") => Err (a type name stands no case: the case\'s struct pattern names a struct, and Int names none)', () => {
  const result = executeTuff(
    "let n = 5; let r = match (n) { case Int => 1; case _ => 0; }; r"
  );
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("compile");
});
test('executeTuff("struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let r = match (temp) { case Some<I32> => 1; case None<I32> => 0; }; r") => 1 (a bare struct case decides by the brand alone: no entries bind)', () => {
  expect(
    executeTuff(
      "struct Some<T> { value : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let temp : Option<I32> = Some<I32> { value : 100 }; let r = match (temp) { case Some<I32> => 1; case None<I32> => 0; }; r"
    )
  ).toEqual({ isOk: true, value: 1 });
});
test('executeTuff("struct P { a : I32, b : Str } let p = P { a : 7, b : "s" }; let r = match (p) { case P { a : x, b : s } => x; case _ => 0; }; r") => 7 (each entry binds its own field: several entries bind several names in the body)', () => {
  expect(
    executeTuff(
      'struct P { a : I32, b : Str } let p = P { a : 7, b : "s" }; let r = match (p) { case P { a : x, b : s } => x; case _ => 0; }; r'
    )
  ).toEqual({ isOk: true, value: 7 });
});
test('executeTuff("struct R { p : *I32 } let a = 5; let r = R { p : &a }; let out = match (r) { case R { p : pp } => *pp; case _ => 0; }; out") => 5 (a shared-reference-typed field binds the name to its box: the deref reads through it)', () => {
  expect(
    executeTuff(
      "struct R { p : *I32 } let a = 5; let r = R { p : &a }; let out = match (r) { case R { p : pp } => *pp; case _ => 0; }; out"
    )
  ).toEqual({ isOk: true, value: 5 });
});
test('executeTuff("struct R { p : *mut I32 } let mut a = 5; let r = R { p : &mut a }; let out = match (r) { case R { p : pp } => { *pp = 9; 0 }; case _ => 0; }; a") => 9 (a mutable-reference-typed field binds the name to its box: the write through the deref lands on the referent)', () => {
  expect(
    executeTuff(
      "struct R { p : *mut I32 } let mut a = 5; let r = R { p : &mut a }; let out = match (r) { case R { p : pp } => { *pp = 9; 0 }; case _ => 0; }; a"
    )
  ).toEqual({ isOk: true, value: 9 });
});