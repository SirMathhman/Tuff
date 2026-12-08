import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";

describe("type aliases", () => {
  test("an alias is its target in bindings", () => {
    expect(executeTuff("type Count = I32; let x : Count = 40; x")).toEqual({
      ok: true,
      value: 40,
    });
    // Suffixed literals still conflict with the width the alias names.
    const conflict = executeTuff("type Count = I32; let x : Count = 5U8");
    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;
    expect(conflict.error.detail).toBe("type.widthConflict");
  });

  test("float aliases compute in the float family", () => {
    expect(executeTuff("type D = F64; let x : D = 1.5; x * 2.0")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("aliases name arrays, tuples, and function types", () => {
    expect(executeTuff("type Row = [I32; 2]; let r : Row = [3, 4]; r[1]")).toEqual({
      ok: true,
      value: 4,
    });
    expect(executeTuff("type Pair = (I32, I32); let t : Pair = (1, 2); t.0")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("type Op = (I32) => I32; fn g(x : I32) => x; let f : Op = g; f(1)")).toEqual(
      { ok: true, value: 1 },
    );
  });

  test("struct fields expand scalar aliases", () => {
    expect(
      executeTuff("type Num = I32; struct P { mut x : Num } let mut p = P { x : 5 }; p.x"),
    ).toEqual({ ok: true, value: 5 });
  });

  test("signatures expand scalar aliases", () => {
    expect(executeTuff("type D = F64; fn f(x : D) => x * 2.0; f(1.5)")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("signatures reject aliases naming structs but accept ones naming arrays", () => {
    const viaStruct = executeTuff(
      "struct Point { mut x : I32 } type P2 = Point; fn f(p : P2) => 1",
    );
    expect(viaStruct.ok).toBe(false);
    if (viaStruct.ok) return;
    expect(viaStruct.error.message).toContain("cannot mention struct 'Point'");
    // An array-naming alias expands to an array parameter, which crosses now.
    expect(executeTuff("type Row = [I32; 2]; fn f(r : Row) : I32 => r[0]; f([5, 6])")).toEqual({
      ok: true,
      value: 5,
    });
  });

  test("aliases chain and order does not matter", () => {
    expect(executeTuff("let x : Count = 7; type Count = I32; x")).toEqual({
      ok: true,
      value: 7,
    });
    expect(executeTuff("type A = I32; type B = A; let x : B = 7; x")).toEqual({
      ok: true,
      value: 7,
    });
  });

  test("an alias declared inside a function body is visible there", () => {
    expect(executeTuff("fn f() => { type Num = I32; let x : Num = 2; x } f()")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("rejects recursive aliases", () => {
    for (const source of ["type A = (A, I32);", "type A = A;", "type A = B; type B = A;"]) {
      const result = executeTuff(source);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.message).toContain("is recursive");
    }
  });

  test("rejects collisions and unsound conditions", () => {
    const base = executeTuff("type I32 = U8;");
    expect(base.ok).toBe(false);
    if (base.ok) return;
    expect(base.error.message).toContain("cannot use a base type name");
    const duplicate = executeTuff("type A = I32; type A = U8;");
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(duplicate.error.message).toContain("declared twice");
    const clash = executeTuff("struct P { mut x : I32 } type P = I32;");
    expect(clash.ok).toBe(false);
    if (clash.ok) return;
    expect(clash.error.message).toContain("collides with a type alias");
    const unsound = executeTuff("type B = Bool > 0;");
    expect(unsound.ok).toBe(false);
    if (unsound.ok) return;
    expect(unsound.error.detail).toBe("type.refinement");
    expect(unsound.error.message).toContain("only integer widths can be compared with a constant");
  });
});

describe("alias conditions", () => {
  test("a condition written at a binding through an alias holds", () => {
    const rejected = executeTuff("type D = I32; let mut x : D > 0 = 5; let y : I32 = 0; x = y");
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.error.message).toContain("not proven");
    expect(executeTuff("type D = I32; let mut x : D > 0 = 5; x")).toEqual({ ok: true, value: 5 });
  });

  test("a condition at an alias definition hop holds", () => {
    const rejected = executeTuff(
      "type E = I32; type D = E > 0; let mut x : D = 5; let y : I32 = 0; x = y",
    );
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.error.message).toContain("not proven");
    expect(executeTuff("type E = I32; type D = E > 0; let x : D = 5; x")).toEqual({
      ok: true,
      value: 5,
    });
  });

  test("a condition on a nested alias element holds", () => {
    expect(executeTuff("type D = I32; let t : (D > 0, I32) = (5, 1); t.0")).toEqual({
      ok: true,
      value: 5,
    });
  });

  test("conditions on alias names hold at every annotation position", () => {
    expect(executeTuff("type D = I32; fn f(x : D > 0) => x; f(5)")).toEqual({ ok: true, value: 5 });
    expect(
      executeTuff("type D = I32; struct P { mut x : D > 0 } let mut p = P { x : 5 }; p.x"),
    ).toEqual({ ok: true, value: 5 });
  });
});
