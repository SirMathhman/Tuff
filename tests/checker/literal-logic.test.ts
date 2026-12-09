import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("executeTuff literal types", () => {
  test("tests a suffixed literal as a type against a matching operand", () => {
    expect(executeTuff("100U8 is 100U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("(100U8 + 0) is 100U8")).toEqual({ ok: true, value: 1 });
  });

  test("tests arithmetic folded through constant lets against a literal type", () => {
    expect(executeTuff("let x = 1U8; let y = 2U8; (x + y) is 3U8")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let x = 1U8; let y = 2U8; x + y")).toEqual({ ok: true, value: 3 });
  });

  test("folds false when the operand is provably a different value or width", () => {
    expect(executeTuff("let y = 200U8; y is 100U8")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("100U8 is 100I32")).toEqual({ ok: true, value: 0 });
  });

  test("rejects an operand whose value is not provable", () => {
    const result = executeTuff("fn f(x : U8) => x is 100U8");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.detail).toBe("type.refinement");
    }
  });

  test("proves the value under an equality guard", () => {
    const source = "fn f(x : U8) : Bool => { if (x == 100) { x is 100U8 } else { false } }";
    expect(executeTuff(`${source}; f(100)`)).toEqual({ ok: true, value: 1 });
    expect(executeTuff(`${source}; f(50)`)).toEqual({ ok: true, value: 0 });
  });

  test("accepts a literal type as an annotation when the value satisfies it", () => {
    expect(executeTuff("let x : 100U8 = 100; x")).toEqual({ ok: true, value: 100 });
  });

  test("rejects an annotation whose initializer does not satisfy the literal", () => {
    expect(executeTuff("let x : 100U8 = 5").ok).toBe(false);
  });

  test("rejects an unsuffixed literal as a type", () => {
    expect(executeTuff("100 is 100").ok).toBe(false);
  });

  test("rejects a literal type combined with a pointer level", () => {
    expect(executeTuff("let x = 100U8; x is *100U8").ok).toBe(false);
    expect(executeTuff("let x = 100U8; x is **100U8").ok).toBe(false);
    expect(executeTuff("let x = 100U8; x is *mut 100U8").ok).toBe(false);
  });

  test("still folds a plain width tested under a pointer", () => {
    expect(executeTuff("let x = 7U8; let r = &x; r is *U8")).toEqual({ ok: true, value: 1 });
  });
});

describe("executeTuff logical operators", () => {
  test("combines two is tests over suffixed literals", () => {
    expect(executeTuff("let x = 1U8; let y = 2U8; x is 1U8 && y is 2U8")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("evaluates and, or, and not over booleans", () => {
    expect(executeTuff("true && true")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("true && false")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("false || true")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("!true")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("!false")).toEqual({ ok: true, value: 1 });
  });

  test("binds not tighter than and, and and tighter than or", () => {
    expect(executeTuff("!true && false")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("true || false && false")).toEqual({ ok: true, value: 1 });
  });

  test("works inside an if condition", () => {
    expect(executeTuff("let a = true; let b = false; if (a && b) { 1 } else { 0 }")).toEqual({
      ok: true,
      value: 0,
    });
    expect(executeTuff("let a = true; let b = false; if (a || b) { 1 } else { 0 }")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("rejects a non-bool operand", () => {
    const result = executeTuff("1 && 2");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.detail).toBe("type.mismatch");
    }
  });

  test("short-circuits a diverging right operand", () => {
    // '&&' on a false left and '||' on a true left skip the right entirely, so
    // the recursing right operand never runs — matching the generated
    // JavaScript's short-circuit, both strategies return the same result.
    const diverge = "fn diverge() : Bool => { diverge() }; ";
    expect(executeTuff(`${diverge}false && diverge()`)).toEqual({ ok: true, value: 0 });
    expect(executeTuff(`${diverge}true || diverge()`)).toEqual({ ok: true, value: 1 });
  });
});

describe("executeTuff is type unions", () => {
  test("tests the operand against each member of a union", () => {
    expect(executeTuff("1U8 is U8 | U16")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1U16 is U8 | I32")).toEqual({ ok: true, value: 0 });
  });

  test("chains more than two members", () => {
    expect(executeTuff("let x = 1U8; x is U8 | U16 | U32")).toEqual({ ok: true, value: 1 });
  });

  test("accepts every shape a single is test accepts as a member", () => {
    expect(executeTuff("let x = 7U8; let r = &x; r is *U8 | I32")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let x = 100U8; x is 100U8 | 200U8")).toEqual({ ok: true, value: 1 });
  });

  test("leaves a lone pipe an unexpected token outside is tests", () => {
    expect(executeTuff("5 | 3").ok).toBe(false);
  });
});
