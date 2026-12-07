import { describe, expect, test } from "bun:test";
import { executeTuff } from "./index.ts";

describe("executeTuff arithmetic", () => {
  test("evaluates a literal integer", () => {
    expect(executeTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("evaluates negative integers and trims whitespace", () => {
    expect(executeTuff(" -42 ")).toEqual({ ok: true, value: -42 });
  });

  test("evaluates addition", () => {
    expect(executeTuff("1 + 2")).toEqual({ ok: true, value: 3 });
  });

  test("applies standard operator precedence", () => {
    expect(executeTuff("1 + 2 * 3")).toEqual({ ok: true, value: 7 });
    expect(executeTuff("2 * 3 + 4 - 6 / 3")).toEqual({ ok: true, value: 8 });
  });

  test("supports subtraction, multiplication, division, and modulo", () => {
    expect(executeTuff("10 - 4")).toEqual({ ok: true, value: 6 });
    expect(executeTuff("3 * 4")).toEqual({ ok: true, value: 12 });
    expect(executeTuff("7 / 2")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("7 % 3")).toEqual({ ok: true, value: 1 });
  });

  test("returns an error diagnostic for invalid source", () => {
    const result = executeTuff("@");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Unexpected character");
    }
  });

  test("returns an error diagnostic for division by zero", () => {
    expect(executeTuff("1 / 0")).toEqual({ ok: false, error: { message: "Division by zero" } });
  });

  test("returns an error diagnostic for incomplete expressions", () => {
    expect(executeTuff("1 +").ok).toBe(false);
    expect(executeTuff("").ok).toBe(false);
  });

  test("returns a diagnostic instead of crashing on deeply nested input", () => {
    const deep = "-".repeat(500) + "1";
    expect(executeTuff(deep).ok).toBe(false);
    const nested = "1+".repeat(500) + "1";
    expect(executeTuff(nested).ok).toBe(false);
    const mixed = "1+(-".repeat(300) + "1";
    expect(executeTuff(mixed).ok).toBe(false);
  });

  test("accepts nesting just under the depth limit", () => {
    // 150 minuses is even, so the result is positive; 250 exceeds the 200-level budget.
    expect(executeTuff("-".repeat(150) + "1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("-".repeat(250) + "1").ok).toBe(false);
  });

  test("evaluates parenthesized expressions", () => {
    expect(executeTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
  });
});

describe("executeTuff variables and references", () => {
  test("rejects braced grouping in expression position", () => {
    // '{' in statement position is always a block statement; braced grouping requires parentheses
    expect(executeTuff("{ 2 + 3 } * 4").ok).toBe(false);
    expect(executeTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
    // A block statement's last statement needs no ';' before the closing brace
    expect(executeTuff("{ 2 + 3; }")).toEqual({ ok: true, value: 5 });
  });

  test("evaluates variable declarations in braced blocks", () => {
    expect(executeTuff("{ let x = 2 + 3; x; }")).toEqual({ ok: true, value: 5 });
  });

  test("evaluates top-level variable declarations", () => {
    expect(executeTuff("let y = 20; y")).toEqual({ ok: true, value: 20 });
  });

  test("supports mutable variables with assignment", () => {
    expect(executeTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
  });

  test("supports compound assignment operators", () => {
    expect(executeTuff("let mut x = 1; x += 2; x")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("let mut y = 10; y -= 3; y")).toEqual({ ok: true, value: 7 });
    expect(executeTuff("let mut z = 4; z *= 5; z")).toEqual({ ok: true, value: 20 });
    expect(executeTuff("let mut w = 20; w /= 4; w")).toEqual({ ok: true, value: 5 });
    expect(executeTuff("let mut v = 10; v %= 3; v")).toEqual({ ok: true, value: 1 });
  });

  test("enforces mutability on compound assignment", () => {
    const result = executeTuff("let x = 1; x += 2");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Cannot assign to immutable variable");
    }
  });

  test("compound assignment division and modulo by zero", () => {
    expect(executeTuff("let mut x = 10; x /= 0").ok).toBe(false);
    expect(executeTuff("let mut y = 10; y %= 0").ok).toBe(false);
  });

  test("supports references with dereferencing", () => {
    expect(executeTuff("let x = 1; let y = &x; *y")).toEqual({ ok: true, value: 1 });
  });

  test("supports mutable references that can modify through dereference assignment", () => {
    expect(executeTuff("let mut x = 0; let y = &mut x; *y = 1; x")).toEqual({ ok: true, value: 1 });
  });

  test("supports nested references", () => {
    // &&x should resolve to a reference to x
    expect(executeTuff("let mut x = 1; let y = &x; let z = &y; *z")).toEqual({
      ok: true,
      value: 1,
    });
    // Chained dereference through reference variable
    expect(executeTuff("let mut y = 5; let r = &y; *r")).toEqual({ ok: true, value: 5 });
  });
});

describe("executeTuff nested references", () => {
  test("nested references derive mutability from the underlying binding", () => {
    // Writing through a flattened nested reference works when the target is mutable
    expect(executeTuff("let mut x = 1; let y = &mut x; let z = &y; *z = 2; x")).toEqual({
      ok: true,
      value: 2,
    });
    // Writing through a flattened nested reference of an immutable target fails
    const result = executeTuff("let x = 1; let y = &x; let z = &y; *z = 2");
    expect(result.ok).toBe(false);
  });

  test("mutation through multi-level nested references (three hops)", () => {
    // Mutable target: writes through a 3-hop chain land on the underlying slot
    expect(
      executeTuff("let mut x = 1; let a = &mut x; let b = &mut a; let c = &mut b; *c = 7; x"),
    ).toEqual({ ok: true, value: 7 });
    // Reads through a 3-hop chain resolve to the underlying value
    expect(
      executeTuff("let mut x = 3; let a = &mut x; let b = &mut a; let c = &mut b; *c"),
    ).toEqual({ ok: true, value: 3 });
    // Immutable target: creating a mutable reference at any hop fails
    expect(executeTuff("let x = 1; let a = &x; let b = &mut a; let c = &mut b; *c = 2").ok).toBe(
      false,
    );
  });
});

describe("executeTuff aliasing and mutability", () => {
  test("references use pointer semantics (aliasing)", () => {
    // Mutation through one reference is visible through another
    expect(executeTuff("let mut x = 1; let a = &mut x; let b = &mut x; *a = 10; *b")).toEqual({
      ok: true,
      value: 10,
    });
    // Reference after reassignment sees the new value
    expect(executeTuff("let mut x = 1; let r = &x; x = 5; *r")).toEqual({ ok: true, value: 5 });
  });

  test("enforces binding mutability on assignment", () => {
    const result = executeTuff("let x = 1; x = 2");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Cannot assign to immutable variable");
    }
  });

  test("prevents creating mutable reference to immutable variable", () => {
    const result = executeTuff("let x = 1; let y = &mut x");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain(
        "Cannot create mutable reference to immutable variable",
      );
    }
  });

  test("prevents writing through mutable reference to immutable variable", () => {
    // This should fail at reference creation time, not at write time
    const result = executeTuff("let x = 1; let y = &mut x; *y = 5");
    expect(result.ok).toBe(false);
  });
});

describe("executeTuff booleans and comparisons", () => {
  test("evaluates boolean literals as numeric values", () => {
    expect(executeTuff("true")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("false")).toEqual({ ok: true, value: 0 });
  });

  test("supports boolean variables", () => {
    expect(executeTuff("let x = true; x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = false; x")).toEqual({ ok: true, value: 0 });
  });

  test("supports comparison operators", () => {
    // Comparisons evaluate to booleans; the public boundary renders them as 1/0.
    expect(executeTuff("1 == 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 == 2")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 != 2")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 != 1")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 < 2")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("2 < 1")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 <= 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("2 <= 1")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("2 > 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 > 2")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("1 >= 1")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 >= 2")).toEqual({ ok: true, value: 0 });
  });

  test("comparisons produce booleans usable in boolean contexts", () => {
    // A comparison result is a boolean, not a number: arithmetic on it is rejected.
    expect(executeTuff("(1 < 2) + 1").ok).toBe(false);
    expect(executeTuff("if (1 < 2) 10 else 20")).toEqual({ ok: true, value: 10 });
  });

  test("prevents comparing booleans with numbers", () => {
    const result = executeTuff("true == 1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("Cannot compare");
    }
  });
});

describe("executeTuff control flow", () => {
  test("supports if-else expressions", () => {
    expect(executeTuff("let x = if (true) 2 else 3; x")).toEqual({ ok: true, value: 2 });
    expect(executeTuff("let x = if (false) 2 else 3; x")).toEqual({ ok: true, value: 3 });
  });

  test("supports blocks as statements that can modify outer variables", () => {
    expect(executeTuff("let mut x = 0; { x = 1; } x")).toEqual({ ok: true, value: 1 });
  });

  test("supports assignment statements as if statement branches", () => {
    expect(executeTuff("let mut x = 0; if (true) x = 1; x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let mut x = 0; if (false) x = 1; x")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("let mut x = 1; if (true) x += 2; x")).toEqual({ ok: true, value: 3 });
  });

  test("supports let declarations as if statement branches", () => {
    // A bare let branch declares in the enclosing scope (no block wrapper)
    expect(executeTuff("if (true) let y = 5; y")).toEqual({ ok: true, value: 5 });
    expect(executeTuff("if (false) let y = 5; y").ok).toBe(false);
  });

  test("supports if statements without else that modify outer variables", () => {
    expect(executeTuff("let mut x = 0; if (true) { x = 1; }; x")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let mut x = 0; if (false) { x = 1; }; x")).toEqual({ ok: true, value: 0 });
    // Missing separator after an if construct is a parse error, not a silent drop
    expect(executeTuff("if (true) 1 2").ok).toBe(false);
    expect(executeTuff("if (true) 1 else 2 3").ok).toBe(false);
  });

  test("if statement is not an expression", () => {
    // An if without else is a statement: it cannot be used where a value is expected
    expect(executeTuff("let x = if (true) 5; x").ok).toBe(false);
    expect(executeTuff("(if (true) 5) + 1").ok).toBe(false);
  });

  test("supports if-else with blocks modifying outer variables", () => {
    expect(executeTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; }; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  // If-else precedence and edge cases
  test("if-else branches parse full expressions (precedence)", () => {
    // if (true) 1 else 2 + 3 parses as if (true) 1 else (2+3) = 5
    expect(executeTuff("if (true) 1 else 2 + 3")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("if (false) 1 else 2 + 3")).toEqual({ ok: true, value: 5 });
  });

  test("if-else with mixed branch types (expression vs block)", () => {
    // Expression consequent, block alternate - condition true so else not executed
    expect(executeTuff("let mut x = 0; if (true) 1 else { x = 2; }; x")).toEqual({
      ok: true,
      value: 0,
    });
    // Block consequent, expression alternate - condition false so else executes
    expect(executeTuff("let mut x = 0; if (false) { x = 1; } else 2; x")).toEqual({
      ok: true,
      value: 0,
    });
    // Use if-else result directly via let binding
    expect(executeTuff("let mut x = 0; let r = if (true) 1 else { x = 2; }; r")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("nested if-else expressions", () => {
    expect(executeTuff("if (true) if (true) 1 else 2 else 3")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("if (true) if (false) 1 else 2 else 3")).toEqual({ ok: true, value: 2 });
    expect(executeTuff("if (false) if (true) 1 else 2 else 3")).toEqual({ ok: true, value: 3 });
  });

  test("if-else with complex conditions", () => {
    expect(executeTuff("if (1 < 2) 10 else 20")).toEqual({ ok: true, value: 10 });
    expect(executeTuff("if (1 > 2) 10 else 20")).toEqual({ ok: true, value: 20 });
    expect(executeTuff("if (1 == 1) 10 else 20")).toEqual({ ok: true, value: 10 });
  });

  test("if-else with empty blocks", () => {
    // Empty block evaluates to 0 (default lastValue)
    expect(executeTuff("if (true) {} else {}")).toEqual({ ok: true, value: 0 });
  });

  test("if-else in arithmetic context via parenthesization", () => {
    // Parenthesized if-else can be used in arithmetic
    expect(executeTuff("(if (true) 1 else 2) * 3")).toEqual({ ok: true, value: 3 });
    expect(executeTuff("(if (false) 1 else 2) + 10")).toEqual({ ok: true, value: 12 });
  });

  test("if-else with side effects in sub-expression position", () => {
    // Side effect through mutable variable assignment in branch
    expect(
      executeTuff("let mut x = 0; let r = if (true) { x = 5; x; } else { x = 10; x; }; x"),
    ).toEqual({ ok: true, value: 5 });
  });
});

describe("executeTuff block scoping and loops", () => {
  test("if-else where both branches declare local variables with same name", () => {
    // Each block creates its own scope, so no conflict
    expect(executeTuff("if (true) { let y = 1; y; } else { let y = 2; y; }")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("if (false) { let y = 1; y; } else { let y = 2; y; }")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("supports while loops", () => {
    expect(executeTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual({
      ok: true,
      value: 4,
    });
    expect(executeTuff("let mut x = 0; while (false) { x += 1; } x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("while loop body accepts bare statements", () => {
    expect(executeTuff("let mut x = 0; while (x < 3) x += 1; x")).toEqual({ ok: true, value: 3 });
  });

  test("while condition must be a boolean", () => {
    expect(executeTuff("let mut x = 0; while (x) { x += 1; }").ok).toBe(false);
    expect(executeTuff("let mut x = 0; while (x < 2) { x += 1; } x")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("while is not an expression", () => {
    expect(executeTuff("let x = while (true) 1;").ok).toBe(false);
  });
});
