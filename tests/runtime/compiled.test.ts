import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../src/index.ts";
import { createRuntime } from "../../src/runtime/runtime.ts";
import { isCell, isStructValue, makeCell } from "../../src/evaluator/environment.ts";
import { isRuntimeCarrier } from "../../src/diagnostic/diagnostic.ts";
import { PLUS, TIMES } from "../prelude.ts";

const SPAN = { start: 0, end: 1 };

/**
 * Runs an action expected to throw a runtime carrier and returns the
 * diagnostic message it carries.
 * @param action - The action that must throw a carrier.
 * @returns The carrier's diagnostic message.
 */
function carrierMessage(action: () => void): string {
  try {
    action();
  } catch (error) {
    assert(isRuntimeCarrier(error), String(error));
    return error.diagnostic.message;
  }
  assert.fail("expected a runtime carrier throw");
}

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

  test("runs a loop that stays within the host's iteration cap", () => {
    const source = PLUS + "let mut i = 0; while (i < 3) { i = plus(i, 1) }; i";
    expect(executeTuff(source, { maxIterations: 3 })).toEqual({ ok: true, value: 3 });
  });

  test("reports the loop cap with the host's count at zero", () => {
    const source = PLUS + "let mut i = 0; while (i < 3) { i = plus(i, 1) }; i";
    const capped = executeTuff(source, { maxIterations: 0 });
    expect(capped.ok).toBe(false);
    if (!capped.ok) {
      expect(capped.error.code).toBe("runtime");
      expect(capped.error.message).toContain("While loop exceeded maximum iteration count (0)");
    }
  });

  test("reports the call-depth cap with the callee text", () => {
    const source = "fn f(v : I32) : I32 => f(v); f(0)";
    const deep = executeTuff(source, { maxCallDepth: 1 });
    expect(deep.ok).toBe(false);
    if (!deep.ok) {
      expect(deep.error.code).toBe("runtime");
      expect(deep.error.message).toContain("Call depth exceeded (1) calling 'f'");
    }
  });
});

describe("runtime namespace helpers", () => {
  test("seeds the builtin args cell from argv and defaults the limits", () => {
    const rt = createRuntime({}, ["program.exe", "a"]);
    expect(isCell(rt.args)).toBe(true);
    expect(rt.args.value).toEqual(["program.exe", "a"]);
    expect(rt.limits.maxIterations).toBe(Infinity);
    expect(rt.limits.maxCallDepth).toBe(512);
    const limited = createRuntime({ maxIterations: 5, maxCallDepth: 2 }, []);
    expect(limited.limits.maxIterations).toBe(5);
    expect(limited.limits.maxCallDepth).toBe(2);
  });

  test("names the host's iteration count in the loop-limit carrier", () => {
    const rt = createRuntime({ maxIterations: 7 }, []);
    expect(carrierMessage(() => rt.checked.loopLimit(SPAN))).toContain(
      "While loop exceeded maximum iteration count (7)",
    );
  });

  test("counts call depth and restores it when the call returns", () => {
    const rt = createRuntime({ maxCallDepth: 2 }, []);
    expect(rt.checked.call(() => 5, [], "f", SPAN)).toBe(5);
    expect(rt.limits.depth).toBe(0);
    expect(rt.checked.call(() => rt.checked.call(() => 6, [], "g", SPAN), [], "f", SPAN)).toBe(6);
    expect(rt.limits.depth).toBe(0);
  });

  test("throws the depth carrier naming the callee that exceeded the cap", () => {
    const rt = createRuntime({ maxCallDepth: 2 }, []);
    const message = carrierMessage(() =>
      rt.checked.call(
        () => rt.checked.call(() => rt.checked.call(() => 7, [], "h", SPAN), [], "g", SPAN),
        [],
        "f",
        SPAN,
      ),
    );
    expect(message).toContain("Call depth exceeded (2) calling 'h'");
  });

  test("delegates arithmetic and carries its diagnostics", () => {
    const rt = createRuntime({}, []);
    expect(rt.checked.arith("+", 2, 3, SPAN)).toBe(5);
    expect(carrierMessage(() => rt.checked.arith("/", 1, 0, SPAN))).toContain("Division by zero");
  });

  test("steps a slice through its borrowed cell when validating an array", () => {
    const rt = createRuntime({}, []);
    expect(rt.checked.arrayOf(makeCell([1, 2]), SPAN)).toEqual([1, 2]);
    expect(rt.checked.arrayOf([3], SPAN)).toEqual([3]);
    expect(carrierMessage(() => rt.checked.arrayOf(5, SPAN))).toContain(
      "Indexed a value that is not an array",
    );
  });

  test("bounds-checks an index read with the shared message", () => {
    const rt = createRuntime({}, []);
    expect(rt.checked.indexRead([1, 2], 1, SPAN)).toBe(2);
    expect(carrierMessage(() => rt.checked.indexRead([1, 2], 2, SPAN))).toContain(
      "Array index 2 is out of range",
    );
  });

  test("reads string lengths and struct fields, carrying the other cases", () => {
    const rt = createRuntime({}, []);
    expect(rt.checked.fieldRead("hi", "length", SPAN)).toBe(2);
    expect(carrierMessage(() => rt.checked.fieldRead("hi", "count", SPAN))).toContain(
      "String has no member 'count'",
    );
    const record = rt.values.struct({ x: 1 });
    expect(rt.checked.fieldRead(record, "x", SPAN)).toBe(1);
    expect(carrierMessage(() => rt.checked.fieldRead(5, "x", SPAN))).toContain(
      "Accessed a field of a value that is not a struct",
    );
  });

  test("writes struct fields and validates the record", () => {
    const rt = createRuntime({}, []);
    const record = rt.values.struct({ x: 1 });
    rt.checked.setField(record, "x", 9, SPAN);
    expect(rt.checked.fieldRead(record, "x", SPAN)).toBe(9);
    expect(carrierMessage(() => rt.checked.setField(5, "x", 9, SPAN))).toContain(
      "Accessed a field of a value that is not a struct",
    );
  });

  test("builds tagged struct records and throws the no-match carrier", () => {
    const rt = createRuntime({}, []);
    expect(isStructValue(rt.values.struct({ x: 1 }))).toBe(true);
    expect(carrierMessage(() => rt.checked.noMatch(SPAN))).toContain("No match arm applied");
  });

  test("copies composites deeply and scalars by identity", () => {
    const rt = createRuntime({}, []);
    const source = [1, 2];
    const copy = rt.values.copy(source);
    assert(Array.isArray(copy), "Internal fault: an array copy is not an array");
    copy[0] = 99;
    expect(source[0]).toBe(1);
    expect(rt.values.copy(5)).toBe(5);
    expect(rt.values.copy("s")).toBe("s");
  });
});
