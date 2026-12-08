import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../src/index.ts";
import { createRuntime } from "../../src/runtime/runtime.ts";
import { isCell, isStructValue } from "../../src/evaluator/environment.ts";
import { PLUS, TIMES } from "../prelude.ts";

describe("compiled path parity", () => {
  test("swallows an unwinding marker into a value-position block", () => {
    // The break inside the block has no loop of its own to unwind, so the
    // evaluator swallows the marker into the declaration; the compiled path
    // must ride the marker out the same way instead of breaking the loop.
    const source =
      PLUS +
      "let mut c = true; let mut n = 0; while (c) { n = plus(n, 1); if (n > 2) { c = false }; let z = { break; 1 }; }; n";
    expect(executeTuff(source)).toEqual({ ok: true, value: 3 });
  });

  test("initializes a shadowing declaration from the outer name", () => {
    // A unique generated binding per declaration keeps the initializer from
    // hitting a temporal dead zone, so it sees the outer value like Tuff says.
    expect(executeTuff(PLUS + "let x = 1; { let x = plus(x, 1); x }")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("dispatches dynamically through a variable that shadows a function", () => {
    const source =
      TIMES + "fn double(v : I32) : I32 => times(v, 2); let double = double; double(21)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 42 });
  });

  test("copies nested tuple storage on read, so element writes never leak", () => {
    expect(executeTuff("let t = (1, (2, 3)); let mut u = t; u.1 = (9, 8); t.1.0")).toEqual({
      ok: true,
      value: 2,
    });
    expect(executeTuff("let t = (1, (2, 3)); let mut u = t; u.1 = (9, 8); u.1.0")).toEqual({
      ok: true,
      value: 9,
    });
  });

  test("dereferences a string handle reference to the raw string", () => {
    expect(executeTuff('let s = "hi"; let r = &s; *r == "hi"')).toEqual({ ok: true, value: 1 });
  });

  test("runs a loop without an iteration cap", () => {
    const source = PLUS + "let mut i = 0; while (i < 3) { i = plus(i, 1) }; i";
    expect(executeTuff(source)).toEqual({ ok: true, value: 3 });
  });

  test("reads a slice length through a call-result base", () => {
    // The call returns the borrowed cell itself, so the recorded base steps
    // through it once before the length read.
    expect(
      executeTuff("fn view(s : *mut [I32]) => s; let mut b = [1, 2]; view(&mut b).length"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("reads a slice length through a dereference of a call result", () => {
    // The demonstrated corner: the call returns a reference to the slice
    // variable, the dereference lands on the variable's storage, and the
    // slice base still steps through its borrowed cell.
    expect(
      executeTuff(
        "fn idv(v : **mut [I32]) => v; let mut b = [1, 2]; let s : *mut [I32] = &mut b; (*idv(&s)).length",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("reads the builtin args length without stepping", () => {
    // The builtin 'args' stores the bare argv array, not a borrowed cell, so
    // its base is never recorded as stepped; the placeholder program name
    // leads the list.
    expect(executeTuff("args.length")).toEqual({ ok: true, value: 1 });
  });

  test("writes a struct field through a dereference", () => {
    expect(
      executeTuff(
        "struct P { mut x : I32 } let mut pt = P { x : 1 }; let pr = &mut pt; (*pr).x = 2; pt.x",
      ),
    ).toEqual({ ok: true, value: 2 });
  });
});

describe("runtime namespace helpers", () => {
  test("seeds the builtin args cell from argv", () => {
    const rt = createRuntime(["program.exe", "a"]);
    expect(isCell(rt.args)).toBe(true);
    expect(rt.args.value).toEqual(["program.exe", "a"]);
  });

  test("delegates arithmetic", () => {
    const rt = createRuntime([]);
    expect(rt.values.arith("+", 2, 3)).toBe(5);
  });

  test("builds tagged struct records", () => {
    const rt = createRuntime([]);
    expect(isStructValue(rt.values.struct({ x: 1 }))).toBe(true);
  });

  test("copies composites deeply and scalars by identity", () => {
    const rt = createRuntime([]);
    const source = [1, 2];
    const copy = rt.values.copy(source);
    assert(Array.isArray(copy), "Internal fault: an array copy is not an array");
    copy[0] = 99;
    expect(source[0]).toBe(1);
    expect(rt.values.copy(5)).toBe(5);
    expect(rt.values.copy("s")).toBe("s");
  });
});
