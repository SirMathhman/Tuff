import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../src/index.ts";
import { createRuntime } from "../../src/runtime/runtime.ts";
import { isCell, isStructValue, makeCell } from "../../src/evaluator/environment.ts";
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
});

describe("runtime namespace helpers", () => {
  test("seeds the builtin args cell from argv", () => {
    const rt = createRuntime(["program.exe", "a"]);
    expect(isCell(rt.args)).toBe(true);
    expect(rt.args.value).toEqual(["program.exe", "a"]);
  });

  test("runs a call helper over the evaluated arguments", () => {
    const rt = createRuntime([]);
    expect(rt.checked.call(() => 5, [])).toBe(5);
  });

  test("delegates arithmetic", () => {
    const rt = createRuntime([]);
    expect(rt.checked.arith("+", 2, 3)).toBe(5);
  });

  test("steps a slice through its borrowed cell when resolving an array", () => {
    const rt = createRuntime([]);
    expect(rt.checked.arrayOf(makeCell([1, 2]))).toEqual([1, 2]);
    expect(rt.checked.arrayOf([3])).toEqual([3]);
  });

  test("reads an element from the resolved storage", () => {
    const rt = createRuntime([]);
    expect(rt.checked.indexRead([1, 2], 1)).toBe(2);
  });

  test("reads string lengths and struct fields", () => {
    const rt = createRuntime([]);
    expect(rt.checked.fieldRead("hi", "length")).toBe(2);
    const record = rt.values.struct({ x: 1 });
    expect(rt.checked.fieldRead(record, "x")).toBe(1);
  });

  test("writes struct fields", () => {
    const rt = createRuntime([]);
    const record = rt.values.struct({ x: 1 });
    rt.checked.setField(record, "x", 9);
    expect(rt.checked.fieldRead(record, "x")).toBe(9);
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
