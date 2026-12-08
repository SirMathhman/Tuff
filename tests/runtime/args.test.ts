import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS } from "../prelude.ts";

describe("the builtin args slice", () => {
  test("runs the motivating spec example", () => {
    expect(executeTuff("args is *[*Str]")).toEqual({ ok: true, value: 1 });
  });

  test("the slice shape does not depend on how many arguments were passed", () => {
    expect(executeTuff("args is *[*Str]", {}, ["a"])).toEqual({ ok: true, value: 1 });
    expect(executeTuff("args is *[*Str]", {}, ["a", "b"])).toEqual({ ok: true, value: 1 });
  });

  test("rejects a literal index past the arguments unless a guard proves it", () => {
    const missing = executeTuff("args[1].length");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.message).toContain("Index is not proven inside");
    expect(executeTuff("let k : USize = 1; if (k < args.length) args[k].length else k")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("leads with the placeholder program name", () => {
    const guard = "let k : USize = 0; if (k < args.length) args[k].length else k";
    expect(executeTuff(guard)).toEqual({ ok: true, value: 11 });
    expect(
      executeTuff("let k : USize = 1; if (k < args.length) args[k].length else k", {}, ["hi"]),
    ).toEqual({ ok: true, value: 2 });
  });

  test("compares an argument with a string literal by content", () => {
    expect(
      executeTuff('let k : USize = 1; if (k < args.length) args[k] == "foo" else false', {}, [
        "foo",
      ]),
    ).toEqual({ ok: true, value: 1 });
  });

  test("reads arguments inside a function, annotated and inferred", () => {
    expect(
      executeTuff(
        'fn first() : *Str => { let k : USize = 0; if (k < args.length) args[k] else "" }; first().length',
        {},
        ["x"],
      ),
    ).toEqual({
      ok: true,
      value: 11,
    });
    expect(
      executeTuff(
        "fn n() => { let k : USize = 1; if (k < args.length) args[k].length else k }; n()",
        {},
        ["hi"],
      ),
    ).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("is shadowed by a declaration", () => {
    expect(executeTuff(PLUS + "let args = [1, 2]; plus(args[0], args[1])")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("function bodies see the builtin, never a caller's shadow", () => {
    const guarded = "let k : USize = 0; if (k < args.length) args[k].length else k";
    expect(executeTuff(`let args = [1, 2]; fn f() => { ${guarded} }; f()`)).toEqual({
      ok: true,
      value: 11,
    });
    expect(executeTuff(`fn f() => { ${guarded} }; { let args = ["abc"]; f() }`)).toEqual({
      ok: true,
      value: 11,
    });
    expect(
      executeTuff(
        'fn g() => { let k : USize = 0; if (k < args.length) args[k] else "" }; fn f() => g(); { let args = ["zz"]; f().length }',
      ),
    ).toEqual({ ok: true, value: 11 });
  });
});

describe("string-handle arrays", () => {
  test("accepts a '*Str' element annotation", () => {
    expect(executeTuff('let xs : [*Str; 2] = ["a", "bb"]; xs[1].length')).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("infers handle elements without an annotation", () => {
    expect(executeTuff('let xs = ["a", "b"]; xs[0].length')).toEqual({ ok: true, value: 1 });
  });

  test("flows through 'is' tests", () => {
    expect(executeTuff('let xs = ["a", "b"]; xs is [*Str; 2]')).toEqual({ ok: true, value: 1 });
    expect(executeTuff('let xs = ["a", "b"]; xs is [*Str; 3]')).toEqual({ ok: true, value: 0 });
    expect(executeTuff("let xs = [1, 2]; xs is [*Str; 2]")).toEqual({ ok: true, value: 0 });
  });

  test("rejects elements that are not scalars or '*Str' handles", () => {
    const mut = executeTuff('let xs : [*mut Str; 2] = ["a", "b"]; xs[0]');
    expect(mut.ok).toBe(false);
    if (!mut.ok) expect(mut.error.message).toContain("Array elements cannot be mutable references");
    const other = executeTuff("let xs : [*I32; 2] = [1, 2]; xs[0]");
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error.message).toContain("Expected 'Str' after '*'");
    const mixed = executeTuff('let xs = ["a", 5]; xs[0]');
    expect(mixed.ok).toBe(false);
  });
});
