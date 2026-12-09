import { describe, expect, test } from "bun:test";
import { executeTuff } from "../../index.ts";
import { PLUS, TIMES, MINUS, plusFor, timesFor } from "../prelude.ts";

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
    expect(executeTuff("1 / 0")).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Division by zero") },
    });
    // A constant zero divisor is an error even in a branch that never runs.
    expect(executeTuff("if (false) { 1 / 0 } else 1").ok).toBe(false);
    // The fold reaches through constant lets, in blocks and at top level.
    expect(executeTuff("if (false) { 1 / { let y = 0; y } } else 1").ok).toBe(false);
    expect(executeTuff("let y = 0; 1 / y").ok).toBe(false);
    // Nested binaries fold too: a zero divisor is static at any depth.
    expect(executeTuff("1 + 0 / 0").ok).toBe(false);
    // A computed divisor is rejected statically until a guard proves it.
    const computed = executeTuff("fn f() => 0; 1 / f()");
    expect(computed.ok).toBe(false);
    if (!computed.ok) expect(computed.error.code).toBe("type");
  });

  test("returns an error diagnostic for incomplete expressions", () => {
    expect(executeTuff("1 +").ok).toBe(false);
    expect(executeTuff("").ok).toBe(false);
  });

  test("handles deeply nested unary operators", () => {
    // 150 minuses is even, so the result is positive.
    expect(executeTuff("-".repeat(150) + "1")).toEqual({ ok: true, value: 1 });
  });

  test("reports a host stack exhaustion as a diagnostic", () => {
    // The language sets no nesting budget: deep enough input exhausts the
    // host's stack, and the boundary reports it instead of throwing.
    const result = executeTuff("-".repeat(300000) + "1");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toBe("runtime.hostStackExhausted");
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
    // A block's final expression without ';' is its value
    expect(executeTuff("{ 2 + 3 }")).toEqual({ ok: true, value: 5 });
  });

  test("evaluates variable declarations in braced blocks", () => {
    expect(executeTuff("{ let x = 2 + 3; x }")).toEqual({ ok: true, value: 5 });
  });

  test("evaluates top-level variable declarations", () => {
    expect(executeTuff("let y = 20; y")).toEqual({ ok: true, value: 20 });
  });

  test("supports mutable variables with assignment", () => {
    expect(executeTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
  });

  test("supports compound assignment operators", () => {
    expect(executeTuff(PLUS + "let mut x = 1; x = plus(x, 2); x")).toEqual({ ok: true, value: 3 });
    expect(executeTuff(MINUS + "let mut y = 10; y = minus(y, 3); y")).toEqual({
      ok: true,
      value: 7,
    });
    expect(executeTuff(TIMES + "let mut z = 4; z = times(z, 5); z")).toEqual({
      ok: true,
      value: 20,
    });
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
    // &y refers to y itself, so each '*' removes one level
    expect(executeTuff("let x = 1; let y = &x; let z = &y; **z")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = 1; let y = &x; let z = &y; *z").ok).toBe(false);
  });
});

describe("executeTuff nested references", () => {
  test("writing through nested references requires '&mut' at every level", () => {
    // Writing requires '&mut' at every level
    expect(executeTuff("let mut x = 1; let mut y = &mut x; let z = &mut y; **z = 2; x")).toEqual({
      ok: true,
      value: 2,
    });
    expect(executeTuff("let mut x = 1; let y = &mut x; let z = &y; **z = 2").ok).toBe(false);
  });

  test("mutation through multi-level nested references (three hops)", () => {
    const chain = "let mut x = 3; let mut a = &mut x; let mut b = &mut a; let c = &mut b; ";
    expect(executeTuff(chain + "***c = 7; x")).toEqual({ ok: true, value: 7 });
    expect(executeTuff(chain + "***c")).toEqual({ ok: true, value: 3 });
    // Immutable target: creating a mutable reference fails
    expect(executeTuff("let x = 1; let mut a = &x; let b = &mut a; **b = 2").ok).toBe(false);
  });
});

describe("executeTuff aliasing and mutability", () => {
  test("references follow borrow rules", () => {
    // Only one '&mut' may be live at a time
    expect(executeTuff("let mut x = 1; let a = &mut x; let b = &mut x; *a = 10; *b").ok).toBe(
      false,
    );
    // x cannot change while a shared reference is still used
    expect(executeTuff("let mut x = 1; let r = &x; x = 5; *r").ok).toBe(false);
    // A borrow ends at its last use
    expect(executeTuff("let mut x = 1; let a = &mut x; *a = 10; let b = &mut x; *b")).toEqual({
      ok: true,
      value: 10,
    });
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
    expect(executeTuff(PLUS + "let mut x = 1; if (true) x = plus(x, 2); x")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("rejects let declarations as unbraced branches", () => {
    expect(executeTuff("if (true) let y = 5; y").ok).toBe(false);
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

  test("rejects if-else with mismatched branch types", () => {
    expect(executeTuff("let mut x = 0; if (true) 1 else { x = 2; }; x").ok).toBe(false);
    expect(executeTuff("let mut x = 0; if (false) { x = 1; } else 2; x").ok).toBe(false);
    expect(executeTuff("let mut x = 0; let r = if (true) 1 else { x = 2; }; r").ok).toBe(false);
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
    expect(executeTuff(TIMES + "times(if (true) 1 else 2, 3)")).toEqual({ ok: true, value: 3 });
    expect(executeTuff(PLUS + "plus(if (false) 1 else 2, 10)")).toEqual({ ok: true, value: 12 });
  });

  test("if-else with side effects in sub-expression position", () => {
    // Side effect through mutable variable assignment in branch
    expect(
      executeTuff("let mut x = 0; let r = if (true) { x = 5; x } else { x = 10; x }; x"),
    ).toEqual({ ok: true, value: 5 });
  });
});

describe("executeTuff block scoping and loops", () => {
  test("if-else where both branches declare local variables with same name", () => {
    // Each block creates its own scope, so no conflict
    expect(executeTuff("if (true) { let y = 1; y } else { let y = 2; y }")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("if (false) { let y = 1; y } else { let y = 2; y }")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("supports while loops", () => {
    expect(executeTuff(PLUS + "let mut x = 0; while (x < 4) { x = plus(x, 1); } x")).toEqual({
      ok: true,
      value: 4,
    });
    expect(executeTuff(PLUS + "let mut x = 0; while (false) { x = plus(x, 1); } x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("while loop body accepts bare statements", () => {
    expect(executeTuff(PLUS + "let mut x = 0; while (x < 3) x = plus(x, 1); x")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("while condition must be a boolean", () => {
    expect(executeTuff(PLUS + "let mut x = 0; while (x) { x = plus(x, 1); }").ok).toBe(false);
    expect(executeTuff(PLUS + "let mut x = 0; while (x < 2) { x = plus(x, 1); } x")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("while is not an expression", () => {
    expect(executeTuff("let x = while (true) 1;").ok).toBe(false);
  });
});

describe("executeTuff is type tests", () => {
  test("folds scalar type tests statically", () => {
    expect(executeTuff("true is Bool")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("false is Bool")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 is Int")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 is Bool")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("true is Int")).toEqual({ ok: true, value: 0 });
  });

  test("tests reference types exactly, mutability included", () => {
    expect(executeTuff("let x = 1; let r = &x; r is *Int")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = 1; let r = &x; r is *mut Int")).toEqual({ ok: true, value: 0 });
    expect(executeTuff("let mut x = 1; let r = &mut x; r is *mut Int")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let mut x = 1; let r = &mut x; r is *Int")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("tests nested pointer types level by level", () => {
    const source = "let mut x = 1; let mut r = &mut x; let rr = &mut r;";
    expect(executeTuff(`${source} rr is *mut *mut Int`)).toEqual({ ok: true, value: 1 });
    expect(executeTuff(`${source} rr is **Int`)).toEqual({ ok: true, value: 0 });
    expect(executeTuff(`${source} rr is *mut *Int`)).toEqual({ ok: true, value: 0 });
  });

  test("binds tighter than comparisons", () => {
    expect(executeTuff("(1 < 2) is Bool")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("1 is Int == true")).toEqual({ ok: true, value: 1 });
  });

  test("rejects unknown type names after is", () => {
    const result = executeTuff("1 is Foo");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("syntax");
      expect(result.error.message).toContain("Fix:");
    }
  });
});

describe("executeTuff suffixed integer literals", () => {
  test("folds a type test on a suffixed literal", () => {
    expect(executeTuff("100U8 is U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("100U8 is Int")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let y = -42I8; y is I8")).toEqual({ ok: true, value: 1 });
  });

  test("unsuffixed literals adopt the shared operand width", () => {
    expect(executeTuff("(100U8 + 1) is U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("((1 + 2) * 3I8) is I8")).toEqual({ ok: true, value: 1 });
  });

  test("variables carry their initializer's width", () => {
    expect(executeTuff("let x = 200U8; x is U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff(plusFor("U8") + "let mut x = 100U8; x = plusU8(x, 1); x is U8")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff("let x = 7I16; let r = &x; r is *I16")).toEqual({ ok: true, value: 1 });
  });

  test("matches numeric patterns against narrow scrutinees", () => {
    const source = "let x = 2I8; match (x) { case 2 => 1; case _ => 0; }";
    expect(executeTuff(source)).toEqual({ ok: true, value: 1 });
  });

  test("rejects out-of-range suffixed literals statically", () => {
    const result = executeTuff("300U8");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain("does not fit U8");
    }
  });

  test("rejects mixing two suffixed widths in one expression", () => {
    expect(executeTuff("100U8 + 1I8").ok).toBe(false);
    expect(executeTuff("let mut x = 100U8; x = 1I8;").ok).toBe(false);
  });

  test("keeps unsuffixed literals as an integer by default", () => {
    expect(executeTuff("1 is Int")).toEqual({ ok: true, value: 1 });
    expect(executeTuff(PLUS + "let x = 5; plus(x, 1)")).toEqual({ ok: true, value: 6 });
  });

  test("accepts the extreme values of every width", () => {
    expect(executeTuff("-128I8")).toEqual({ ok: true, value: -128 });
    expect(executeTuff("255U8")).toEqual({ ok: true, value: 255 });
    expect(executeTuff("65535U16").ok).toBe(true);
    expect(executeTuff("9007199254740991U64").ok).toBe(true);
  });

  test("rejects the value just outside a width", () => {
    expect(executeTuff("-129I8").ok).toBe(false);
    expect(executeTuff("256U8").ok).toBe(false);
    expect(executeTuff("-200I8").ok).toBe(false);
  });

  test("adopts widths through dereferences and comparisons", () => {
    // 'is' binds tighter than '*', so the dereference is parenthesized first.
    expect(executeTuff("let x = 7U8; let r = &x; (*r) is U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("((100U8 + 1) == 101) is Bool")).toEqual({ ok: true, value: 1 });
  });
});

describe("executeTuff literal types", () => {
  test("tests a suffixed literal as a type against a matching operand", () => {
    expect(executeTuff("100U8 is 100U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("(100U8 + 0) is 100U8")).toEqual({ ok: true, value: 1 });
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
});

describe("executeTuff annotated declarations", () => {
  test("evaluates an annotated declaration of its initializer", () => {
    expect(executeTuff("let x : U8 = 100U8; x")).toEqual({ ok: true, value: 100 });
  });

  test("unsuffixed literals and arithmetic adopt the annotated width", () => {
    expect(executeTuff("let x : U8 = 1; x is U8")).toEqual({ ok: true, value: 1 });
    expect(executeTuff(timesFor("I16") + "let y : I16 = 2 + 3; timesI16(y, 2)")).toEqual({
      ok: true,
      value: 10,
    });
  });

  test("rejects an explicitly different width than the annotation", () => {
    expect(executeTuff("let x : U8 = 100I8").ok).toBe(false);
    expect(executeTuff("let x : I32 = 100U8").ok).toBe(false);
  });

  test("accepts scalar and pointer annotations with matching types", () => {
    expect(executeTuff("let b : Bool = true; b")).toEqual({ ok: true, value: 1 });
    expect(executeTuff("let x = 7; let p : *I32 = &x; *p")).toEqual({ ok: true, value: 7 });
    expect(executeTuff("let mut x = 1; let p : *mut I32 = &mut x; *p")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("rejects a pointer annotation whose mutability disagrees", () => {
    expect(executeTuff("let mut x = 1; let p : *I32 = &mut x").ok).toBe(false);
  });

  test("rejects an unknown type name after ':'", () => {
    const result = executeTuff("let x : Foo = 1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("syntax");
      expect(result.error.detail).toBe("syntax.typeNameExpected");
    }
  });
});

describe("executeTuff else-if and compound dereference", () => {
  test("allows 'else if' without a final 'else'", () => {
    const source = "let mut x = 0; if (false) { x = 1; } else if (true) { x = 2; } x";
    expect(executeTuff(source)).toEqual({ ok: true, value: 2 });
  });

  test("supports compound assignment through a reference", () => {
    expect(executeTuff(PLUS + "let mut x = 0; let r = &mut x; *r = plus(*r, 1); x")).toEqual({
      ok: true,
      value: 1,
    });
    expect(executeTuff(PLUS + "let x = 0; let r = &x; *r = plus(*r, 1)").ok).toBe(false);
  });
});

describe("executeTuff diagnostics", () => {
  test("explains each rejection and names its stage", () => {
    const cases = {
      "": "syntax",
      "@": "syntax",
      "1 +": "syntax",
      "{ let x = 1 }": "syntax",
      // Constant divisors fold at check time, so div by zero is a static error.
      "1 / 0": "type",
      "1 % 0": "type",
    };
    const later = { "1 + true": "type" };
    for (const [source, code] of Object.entries({ ...cases, ...later })) {
      const result = executeTuff(source);
      expect(result).toMatchObject({ ok: false, error: { code } });
      if (!result.ok) expect(result.error.message).toContain("Fix:");
    }
  });
});
