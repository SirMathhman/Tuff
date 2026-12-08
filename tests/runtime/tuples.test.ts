import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, plusFor } from "../prelude.ts";

describe("tuple declarations end to end", () => {
  test("runs the motivating example", () => {
    const source = PLUS + "let tuple : (I32, I32) = (3, 4); plus(tuple.0, tuple.1)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 7 });
  });

  test("infers each element's type without an annotation", () => {
    expect(executeTuff("let t = (3, 4); t.1")).toEqual({ ok: true, value: 4 });
    expect(executeTuff("let t = ((1, 2), 3); t.0.1")).toEqual({ ok: true, value: 2 });
  });

  test("an annotation demands widths and unsuffixed literals adopt them", () => {
    expect(executeTuff(plusFor("U8") + "let t : (U8, I32) = (200, 1); plusU8(t.0, 1)")).toEqual({
      ok: true,
      value: 201,
    });
    expect(executeTuff("let t : (I32, I32) = (-3, 4); t.0")).toEqual({ ok: true, value: -3 });
    const conflict = executeTuff("let t : (I32, I32) = (1U8, 2); t.0");
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.detail).toBe("type.widthConflict");
  });

  test("keeps element writes behind the variable's 'mut'", () => {
    const source = "let mut t = (1, 2); t.0 = 5; t.0";
    expect(executeTuff(source)).toEqual({ ok: true, value: 5 });
    const immutable = executeTuff("let t = (1, 2); t.0 = 5; t.0");
    expect(immutable.ok).toBe(false);
    if (!immutable.ok) {
      expect(immutable.error.message).toContain(
        "Cannot assign to an element of immutable variable 't'",
      );
    }
  });

  test("compound element writes update in place", () => {
    expect(executeTuff(PLUS + "let mut t = (1, 2); t.1 = plus(t.1, 3); t.1")).toEqual({
      ok: true,
      value: 5,
    });
    const immutable = executeTuff(PLUS + "let t = (1, 2); t.1 = plus(t.1, 3); t.1");
    expect(immutable.ok).toBe(false);
    if (!immutable.ok) expect(immutable.error.message).toContain("immutable variable 't'");
  });

  test("copies tuples on read so mutations do not leak", () => {
    const source = "let mut a = (1, 2); let mut b = a; a.0 = 9; b.0";
    expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
  });
});

describe("tuple nesting and composite elements", () => {
  test("nests tuples with adoption at every depth", () => {
    const source = PLUS + "let t : ((I32, I32), I32) = ((1, 2), 3); plus(t.0.1, t.1)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 5 });
  });

  test("adopts widths into a nested element write", () => {
    const source =
      PLUS + "let mut t : ((I32, I32), I32) = ((1, 2), 3); t.0 = (10, 20); plus(t.0.0, t.0.1)";
    expect(executeTuff(source)).toEqual({ ok: true, value: 30 });
  });

  test("holds arrays and structs as elements", () => {
    expect(executeTuff(PLUS + "let t : ([I32; 2], I32) = ([1, 2], 3); plus(t.0[0], t.1)")).toEqual({
      ok: true,
      value: 4,
    });
    const withStruct = executeTuff(
      PLUS +
        "struct P { x : I32, y : I32 } let t : (P, I32) = (P { x : 1, y : 2 }, 3); plus(t.0.x, t.1)",
    );
    expect(withStruct).toEqual({ ok: true, value: 4 });
  });

  test("rejects reference elements like arrays and structs do", () => {
    const failed = executeTuff("let r = 1; let t = (&r, 2); t.0");
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("Tuple elements cannot be references");
  });
});

describe("tuple shape rules and rejected boundaries", () => {
  test("holds at least two elements and leaves grouping parens alone", () => {
    expect(executeTuff("let x = (3); x")).toEqual({ ok: true, value: 3 });
    const oneElement = executeTuff("let t : (I32) = (3); t");
    expect(oneElement.ok).toBe(false);
    if (!oneElement.ok) {
      expect(oneElement.error.message).toContain("Expected at least two elements");
    }
  });

  test("bounds-checks element indices statically", () => {
    const failed = executeTuff("let t = (1, 2); t.2");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.detail).toBe("type.indexOutOfBounds");
      expect(failed.error.message).toContain("Tuple index 2 is out of range");
    }
    const onScalar = executeTuff("let x = 1; x.0");
    expect(onScalar.ok).toBe(false);
    if (!onScalar.ok) expect(onScalar.error.message).toContain("Only tuples hold elements");
  });

  test("rejects initializer length mismatch with a coded diagnostic", () => {
    const failed = executeTuff("let t : (I32, I32) = (1, 2, 3); t.0");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.detail).toBe("type.tupleLengthMismatch");
      expect(failed.error.message).toContain("holds 3 elements");
    }
  });

  test("rejects comparing whole tuples with a coded diagnostic", () => {
    const failed = executeTuff("let t = (1, 2); let u = (3, 4); t == u");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.detail).toBe("type.tupleUnsupported");
      expect(failed.error.message).toContain("Cannot compare");
    }
  });

  test("rejects 'is' on tuple types", () => {
    const failed = executeTuff("let t = (1, 2); t is (I32, I32)");
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("'is' cannot test tuple types");
  });

  test("keeps the call boundary scalar-only", () => {
    const signature = executeTuff("fn f(x : (I32, I32)) => x.0; 0");
    expect(signature.ok).toBe(false);
    if (!signature.ok) {
      expect(signature.error.message).toContain("cannot mention a tuple in its signature");
    }
    const result = executeTuff("fn f() => (1, 2); 0");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("cannot return a tuple");
    const reference = executeTuff("let t = (1, 2); let r = &t; 1");
    expect(reference.ok).toBe(false);
    if (!reference.ok)
      expect(reference.error.message).toContain("Cannot take a reference to tuple");
  });

  test("rejects a tuple as the program result", () => {
    const failed = executeTuff("let t = (1, 2); t");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.message).toContain("Expected a numeric value, got a tuple");
      expect(failed.error.message).toContain("end the program with a number");
    }
  });
});
