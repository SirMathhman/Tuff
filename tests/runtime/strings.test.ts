import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("string literals end to end", () => {
  test("runs the motivating example", () => {
    expect(executeTuff('let str : *Str = "hello"; str.length')).toEqual({ ok: true, value: 5 });
  });

  test("infers the handle type without an annotation", () => {
    expect(executeTuff('let s = "hi"; s.length')).toEqual({ ok: true, value: 2 });
    expect(executeTuff('"hello".length')).toEqual({ ok: true, value: 5 });
  });

  test("counts code points, not UTF-16 units or bytes", () => {
    expect(executeTuff('let s = "a\\n\\t"; s.length')).toEqual({ ok: true, value: 3 });
    expect(executeTuff('let s = "é"; s.length')).toEqual({ ok: true, value: 1 });
    expect(executeTuff('let s = "😀"; s.length')).toEqual({ ok: true, value: 1 });
    expect(executeTuff('let s = ""; s.length')).toEqual({ ok: true, value: 0 });
  });

  test("recognizes escapes including the escaped quote", () => {
    expect(executeTuff('let s = "a\\"b"; s.length')).toEqual({ ok: true, value: 3 });
  });

  test("flows through 'is' tests, mutation, and function parameters", () => {
    expect(executeTuff('let s = "hi"; s is *Str')).toEqual({ ok: true, value: 1 });
    expect(executeTuff('let s = "hi"; s is *mut Str')).toEqual({ ok: true, value: 0 });
    expect(executeTuff('let mut s = "hi"; s = "yo"; s.length')).toEqual({ ok: true, value: 2 });
    expect(executeTuff('fn len(s : *Str) : USize => s.length; len("abc")')).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("rejects a bare Str annotation and members other than 'length'", () => {
    const bare = executeTuff('let s : Str = "hi"; s.length');
    expect(bare.ok).toBe(false);
    const unknown = executeTuff('let s = "hi"; s.lengths');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.message).toContain("String has no member 'lengths'");
    const numeric = executeTuff("let n = 5; n.length");
    expect(numeric.ok).toBe(false);
    if (!numeric.ok) expect(numeric.error.message).toContain("Only structs have fields");
  });

  test("rejects dereferencing a string handle", () => {
    const direct = executeTuff('let s = "hi"; *s');
    expect(direct.ok).toBe(false);
    if (!direct.ok) expect(direct.error.message).toContain("Cannot dereference a string handle");
    const intoStr = executeTuff('let s = "hi"; let t : Str = *s; t');
    expect(intoStr.ok).toBe(false);
    if (!intoStr.ok) expect(intoStr.error.message).toContain("Cannot dereference a string handle");
  });

  test("reads '.length' through a reference, a call, and a parenthesized literal", () => {
    expect(executeTuff('let s = "hi"; let p = &s; (*p).length')).toEqual({
      ok: true,
      value: 2,
    });
    expect(executeTuff('fn hi() : *Str => "hi"; hi().length')).toEqual({
      ok: true,
      value: 2,
    });
    expect(executeTuff('("hi").length')).toEqual({ ok: true, value: 2 });
  });

  test("compares strings by content", () => {
    expect(executeTuff('let a = "hi"; let b = "hi"; a == b')).toEqual({ ok: true, value: 1 });
    expect(executeTuff('let a = "hi"; a != "yo"')).toEqual({ ok: true, value: 1 });
  });

  test("keeps strings out of ordering, results, and tuple elements", () => {
    const ordering = executeTuff('let s = "hi"; s < "yo"');
    expect(ordering.ok).toBe(false);
    if (!ordering.ok) expect(ordering.error.message).toContain("Cannot compare &Str with &Str");
    const result = executeTuff('"hi"');
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error.message).toContain("Expected a numeric value, got a reference");
    const tuple = executeTuff('let t = ("hi", 5); t.0.length');
    expect(tuple.ok).toBe(false);
  });
});
