import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("fixed-length string handles", () => {
  test("binds a literal whose length matches the annotation", () => {
    expect(executeTuff(`let foo : *Str[4] = "test"; foo.length`)).toEqual({ ok: true, value: 4 });
    expect(executeTuff(`let foo : *Str[4] = "test"; let bar : *Str[4] = foo; bar.length`)).toEqual({
      ok: true,
      value: 4,
    });
  });

  test("folds a length through immutable lets and blocks", () => {
    expect(executeTuff(`let s = "test"; let foo : *Str[4] = s; foo.length`)).toEqual({
      ok: true,
      value: 4,
    });
    expect(executeTuff(`let foo : *Str[4] = { let s = "test"; s }; foo.length`)).toEqual({
      ok: true,
      value: 4,
    });
  });

  test("counts code points, not UTF-16 units", () => {
    expect(executeTuff(`let foo : *Str[5] = "héllo"; foo.length`)).toEqual({ ok: true, value: 5 });
  });

  test("re-proves a mutable binding's length on assignment", () => {
    expect(executeTuff(`let mut foo : *Str[2] = "ab"; foo = "cd"; foo.length`)).toEqual({
      ok: true,
      value: 2,
    });
    const rejected = [
      `let mut foo : *Str[4] = "test"; foo = "hello";`,
      // A write through a mutable reference bypasses the proof every direct
      // assignment goes through, so the reference itself is refused.
      `let mut foo : *Str[4] = "test"; let r = &mut foo; *r = "hi";`,
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });

  test("rejects a length the initializer cannot prove", () => {
    const rejected = [
      `let foo : *Str[5] = "test"; foo.length`,
      `let s = "hello"; let foo : *Str[4] = s; foo.length`,
      `let mut s = "test"; let foo : *Str[4] = s; foo.length`,
      `fn f() : *Str => "test"; let foo : *Str[4] = f(); foo.length`,
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });

  test("rejects the suffix outside a variable binding", () => {
    const rejected = [
      `fn f(s : *Str[4]) => s.length; f("test")`,
      `fn f() : *Str[4] => "test"; f()`,
      `fn apply(g : (*Str[4]) => I32) => 0; 0`,
      `let arr = ["a", "b"]; let s : *[*Str[4]] = &arr; s.length`,
      `type Foo = *Str[4]; let x : Foo = "test"; x.length`,
      `let a : [*Str[4]; 2] = ["te", "st"]; a[0].length`,
      `if ("test" is *Str[4]) { 1 } else { 0 }`,
      `if ("t" is *[*Str[4]]) { 1 } else { 0 }`,
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });

  test("rejects malformed length suffixes", () => {
    const rejected = [
      `let foo : Str[4] = "test"; foo.length`,
      `let foo : *mut Str[4] = "test"; foo.length`,
      `let foo : **Str[4] = "test"; foo.length`,
      `let foo : *Str[0] = ""; foo.length`,
      `let foo : *Str[1.5] = "x"; foo.length`,
      `let foo : *Str[x] = "x"; foo.length`,
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });
});

describe("string indexing at proven lengths", () => {
  test("reads a code point from a pinned binding", () => {
    expect(executeTuff(`let foo : *Str[4] = "test"; foo[0] == 't'`)).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff(`let foo : *Str[4] = "test"; foo[2]`)).toEqual({ ok: true, value: 115 });
  });

  test("reads a code point from a folded let and a literal base", () => {
    expect(executeTuff(`let s = "hello"; s[0]`)).toEqual({ ok: true, value: 104 });
    expect(executeTuff(`"test"[1] == 'e'`)).toEqual({ ok: true, value: 1 });
  });

  test("counts code points, not UTF-16 units, when indexing", () => {
    expect(executeTuff(`let s = "héllo"; s[1] == 'é'`)).toEqual({ ok: true, value: 1 });
  });

  test("proves a folded index constant and refuses everything else", () => {
    expect(executeTuff(`let foo : *Str[4] = "test"; let i : USize = 2; foo[i] == 's'`)).toEqual({
      ok: true,
      value: 1,
    });
    const rejected = [
      `let foo : *Str[4] = "test"; foo[4]`,
      `let foo : *Str[4] = "test"; let i : USize = 6; foo[i]`,
      `let mut s = "hello"; s[0]`,
      `fn f(s : *Str) : Char => s[0]`,
      `fn f() : *Str => "test"; f()[0]`,
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });

  test("re-proves a mutable pinned binding and refuses writes", () => {
    expect(executeTuff(`let mut foo : *Str[4] = "test"; foo = "ot2!"; foo[0] == 'o'`)).toEqual({
      ok: true,
      value: 1,
    });
    const rejected = [
      `let mut foo : *Str[4] = "test"; foo = "ot"; foo[0]`,
      `let foo : *Str[4] = "test"; foo[0] = 'x'`,
      `let mut foo : *Str[4] = "test"; foo[0] += 'x'`,
    ];
    for (const source of rejected) {
      expect(executeTuff(source)).toMatchObject({ ok: false });
    }
  });
});
