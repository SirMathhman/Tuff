import { describe, expect, test } from "bun:test";
import { interpretTuff, lex, parse, validate } from "../src/index.ts";

/**
 * Runs the pipeline up to (and including) validation, returning the raw diagnostic.
 *
 * @purpose Lets tests assert on the diagnostic kind, which interpretTuff formats away.
 */
function validateSource(source: string) {
  const lexed = lex(source);
  if (!lexed.ok) {
    return lexed;
  }
  const parsed = parse(lexed.value);
  if (!parsed.ok) {
    return parsed;
  }
  return validate(parsed.value);
}

describe("interpretTuff", () => {
  test("interprets an integer literal", () => {
    expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
  });

  test("interprets a sum of integer literals", () => {
    expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
  });

  test("interprets a sum without spaces", () => {
    expect(interpretTuff("1+2")).toEqual({ ok: true, value: 3 });
  });

  test("ignores surrounding whitespace", () => {
    expect(interpretTuff(" 1 + 2 ")).toEqual({ ok: true, value: 3 });
  });

  test("interprets a sum with subtraction", () => {
    expect(interpretTuff("2 + 3 - 4")).toEqual({ ok: true, value: 1 });
  });

  test("applies multiplication before addition", () => {
    expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
  });

  test("honors parentheses", () => {
    expect(interpretTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
  });

  test("interprets a negative literal", () => {
    expect(interpretTuff("-5")).toEqual({ ok: true, value: -5 });
  });

  test("interprets a unary minus after an operator", () => {
    expect(interpretTuff("1 + -2")).toEqual({ ok: true, value: -1 });
  });

  test("binds unary minus tighter than multiplication", () => {
    expect(interpretTuff("2 * -3")).toEqual({ ok: true, value: -6 });
  });

  test("returns an error for an unterminated unary minus", () => {
    expect(interpretTuff("-")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 1: expected an expression (an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression)",
    });
  });

  test("honors brace grouping", () => {
    expect(interpretTuff("{ 2 + 3 } * 4")).toEqual({ ok: true, value: 20 });
  });

  test("performs integer division", () => {
    expect(interpretTuff("10 / 3")).toEqual({ ok: true, value: 3 });
  });

  test("truncates division toward zero", () => {
    expect(interpretTuff("1 / 2")).toEqual({ ok: true, value: 0 });
  });

  test("returns an error for division by zero", () => {
    expect(interpretTuff("1 / 0")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: division by zero (replace the divisor with a non-zero value)",
    });
  });

  test("returns an error for a double plus", () => {
    expect(interpretTuff("1 + +2")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 4: expected an expression after '+' (an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression)",
    });
  });

  test("returns an error for an undefined variable", () => {
    expect(interpretTuff("abc")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: undefined variable 'abc' (declare it with 'let name = value' before using it)",
    });
  });

  test("binds a variable in a block and uses it", () => {
    expect(interpretTuff("{ let x = 5; x } * 4")).toEqual({
      ok: true,
      value: 20,
    });
  });

  test("supports multiple statements in a block", () => {
    expect(interpretTuff("{ let a = 1; let b = 2; a + b }")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("allows let at top level", () => {
    expect(interpretTuff("let x = 5; x + 1")).toEqual({ ok: true, value: 6 });
  });

  test("accepts a type annotation that matches the initializer", () => {
    expect(interpretTuff("let x : Bool = true; x")).toEqual({
      ok: true,
      value: 1,
    });
    expect(interpretTuff("let x : Int = 5; x")).toEqual({
      ok: true,
      value: 5,
    });
    expect(interpretTuff("let mut x : Int = 0; x += 2; x")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("returns an error when the initializer's type mismatches the annotation", () => {
    expect(interpretTuff("let x : Int = true; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got bool, expected int (the initializer's type must match the declared type)",
    });
    expect(interpretTuff("let x : Bool = 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected bool (the initializer's type must match the declared type)",
    });
  });

  test("returns an error when the annotation names a non-type", () => {
    expect(interpretTuff("let x : Foo = 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 8: expected a type name after ':' (name the expected type: 'Int' or 'Bool')",
    });
  });

  test("reassigns a mutable variable", () => {
    expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("returns an error when assigning to an immutable variable", () => {
    expect(interpretTuff("let x = 1; x = 2; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 11: variable 'x' is not mutable (declare it with 'let mut name = value' to allow reassignment)",
    });
  });

  test("returns an error when assigning to an undefined variable", () => {
    expect(interpretTuff("x = 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: undefined variable 'x' (declare it with 'let name = value' before using it)",
    });
  });

  test("interprets boolean literals as 1 and 0", () => {
    expect(interpretTuff("let x = true; x")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("let x = false; x")).toEqual({ ok: true, value: 0 });
  });

  test("returns an error when a boolean enters arithmetic", () => {
    expect(interpretTuff("true + true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
    const validated = validateSource("true + true");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("returns an error when assigning a boolean to an integer variable", () => {
    expect(interpretTuff("let mut x = 0; x = true; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 15: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
    const validated = validateSource("let mut x = 0; x = true; x");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("keeps a boolean's type across a block boundary", () => {
    expect(interpretTuff("let x = { true }; x + 1")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 20: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
    const validated = validateSource("let x = { true }; x + 1");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("lets a block return a boolean value", () => {
    expect(interpretTuff("let x = { true }; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("keeps a boolean's type across nested blocks", () => {
    expect(interpretTuff("let x = { { true } }; x + 1")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 24: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("interprets logical or of boolean literals", () => {
    expect(interpretTuff("true || false")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("false || false")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("false || true")).toEqual({ ok: true, value: 1 });
  });

  test("checks both operands of logical or statically", () => {
    // Even though evaluation short-circuits on a true left side, validation
    // type-checks both operands, so an integer right side is rejected.
    expect(interpretTuff("true || 1 / 0")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: type mismatch: got int, expected bool (only booleans may be combined with '||' or assigned to boolean variables)",
    });
  });

  test("returns an error when an integer enters logical or", () => {
    expect(interpretTuff("1 || true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: type mismatch: got int, expected bool (only booleans may be combined with '||' or assigned to boolean variables)",
    });
    const validated = validateSource("1 || true");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("stores a logical or result in a boolean variable", () => {
    expect(interpretTuff("let x = true || false; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("interprets ordering comparisons of integers", () => {
    expect(interpretTuff("1 < 2")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("2 < 1")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("2 <= 2")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("3 > 2")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("2 >= 3")).toEqual({ ok: true, value: 0 });
  });

  test("interprets equality comparisons", () => {
    expect(interpretTuff("1 == 1")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("1 != 2")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("true == true")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("true != false")).toEqual({ ok: true, value: 1 });
  });

  test("returns an error when a boolean enters an ordering comparison", () => {
    expect(interpretTuff("true < 1")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: type mismatch: got bool, expected int (booleans cannot be used with '<' or assigned to integer variables)",
    });
  });

  test("returns an error when equality mixes types", () => {
    expect(interpretTuff("1 == true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: type mismatch: got int, expected bool (only booleans may be combined with '==' or assigned to boolean variables)",
    });
  });

  test("binds a comparison result to a boolean variable", () => {
    expect(interpretTuff("let x = 1 < 2; x")).toEqual({ ok: true, value: 1 });
  });

  test("combines comparisons with logical or", () => {
    expect(interpretTuff("1 < 2 || 3 > 4")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("1 > 2 || 3 < 4")).toEqual({ ok: true, value: 1 });
  });

  test("interprets logical and of boolean literals", () => {
    expect(interpretTuff("true && true")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("true && false")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("false && true")).toEqual({ ok: true, value: 0 });
  });

  test("checks both operands of logical and statically", () => {
    // Even though evaluation short-circuits on a false left side, validation
    // type-checks both operands, so an integer right side is rejected.
    expect(interpretTuff("false && 1 / 0")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 6: type mismatch: got int, expected bool (only booleans may be combined with '&&' or assigned to boolean variables)",
    });
  });

  test("returns an error when an integer enters logical and", () => {
    expect(interpretTuff("1 && true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: type mismatch: got int, expected bool (only booleans may be combined with '&&' or assigned to boolean variables)",
    });
    const validated = validateSource("1 && true");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("binds logical and tighter than logical or", () => {
    // false || (true && false) -> false
    expect(interpretTuff("false || true && false")).toEqual({
      ok: true,
      value: 0,
    });
    // (true && false) || true -> true
    expect(interpretTuff("true && false || true")).toEqual({
      ok: true,
      value: 1,
    });
    // true || (false && false) -> true
    expect(interpretTuff("true || false && false")).toEqual({
      ok: true,
      value: 1,
    });
    // (false && true) || true -> true
    expect(interpretTuff("false && true || true")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("stores a logical and result in a boolean variable", () => {
    expect(interpretTuff("let x = true && false; x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("interprets logical not of boolean literals", () => {
    expect(interpretTuff("!true")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("!false")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("!!true")).toEqual({ ok: true, value: 1 });
  });

  test("returns an error when an integer is negated", () => {
    expect(interpretTuff("!1")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected bool (only booleans may be negated with '!' or assigned to boolean variables)",
    });
    const validated = validateSource("!1");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("binds logical not tighter than comparisons", () => {
    expect(interpretTuff("!1 < 2")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected bool (only booleans may be negated with '!' or assigned to boolean variables)",
    });
    expect(interpretTuff("!(1 < 2)")).toEqual({ ok: true, value: 0 });
  });

  test("combines logical not with comparisons and logical operators", () => {
    expect(interpretTuff("!false && true")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("!(1 > 2) || false")).toEqual({ ok: true, value: 1 });
  });

  test("selects the then branch of an if-expression", () => {
    expect(interpretTuff("let x = if (true) 2 else 3; x")).toEqual({
      ok: true,
      value: 2,
    });
    expect(interpretTuff("if (true) 2 else 3")).toEqual({ ok: true, value: 2 });
  });

  test("selects the else branch of an if-expression", () => {
    expect(interpretTuff("if (false) 2 else 3")).toEqual({
      ok: true,
      value: 3,
    });
    expect(interpretTuff("if (1 < 2) 2 else 3")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("returns an error when an if-expression's branches differ in type", () => {
    expect(interpretTuff("if (true) 1 else true")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got bool, expected int (both branches of an if-expression must share a type)",
    });
    const validated = validateSource("if (true) 1 else true");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("returns an error when an if-expression's condition is not a boolean", () => {
    expect(interpretTuff("if (1) 2 else 3")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected bool (the if-expression's condition must be a boolean)",
    });
  });

  test("binds an if-expression tighter than arithmetic", () => {
    expect(interpretTuff("1 + if (true) 2 else 3")).toEqual({
      ok: true,
      value: 3,
    });
    // The then branch is '1'; the else branch '2 * 3' is never evaluated.
    expect(interpretTuff("if (true) 1 else 2 * 3")).toEqual({
      ok: true,
      value: 1,
    });
    expect(interpretTuff("if (false) 1 else 2 * 3")).toEqual({
      ok: true,
      value: 6,
    });
  });

  test("evaluates only the chosen branch of an if-expression", () => {
    expect(interpretTuff("if (true) 1 else 1 / 0")).toEqual({
      ok: true,
      value: 1,
    });
    expect(interpretTuff("if (false) 1 / 0 else 1")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("stores an if-expression result in a boolean variable", () => {
    expect(interpretTuff("let x = if (true) true else false; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("reassigns a mutable variable with compound operators", () => {
    expect(interpretTuff("let mut x = 1; x += 2; x")).toEqual({
      ok: true,
      value: 3,
    });
    expect(interpretTuff("let mut x = 5; x -= 2; x")).toEqual({
      ok: true,
      value: 3,
    });
    expect(interpretTuff("let mut x = 2; x *= 3; x")).toEqual({
      ok: true,
      value: 6,
    });
    expect(interpretTuff("let mut x = 7; x /= 2; x")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("returns an error when compounding into an immutable variable", () => {
    expect(interpretTuff("let x = 1; x += 2; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 11: variable 'x' is not mutable (declare it with 'let mut name = value' to allow reassignment)",
    });
  });

  test("returns an error when a compound operator mixes types", () => {
    expect(interpretTuff("let mut x = true; x += 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 20: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
  });

  test("returns an error for division by zero in a compound operator", () => {
    expect(interpretTuff("let mut x = 1; x /= 0; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: division by zero (replace the divisor with a non-zero value)",
    });
  });

  test("returns an error when a compound operator has no value", () => {
    expect(interpretTuff("let mut x = 1; x += ; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 20: unexpected ';' (an expression is an integer, a variable, a boolean, a negation, an if-expression, or a grouped expression)",
    });
  });

  test("treats a block ending in ';' as a statement", () => {
    expect(interpretTuff("let mut x = 0; { x = 1; } x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("lets a block statement declare variables", () => {
    expect(interpretTuff("{ let a = 1; let b = 2; } a + b")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("keeps a block with a trailing expression as an expression", () => {
    expect(interpretTuff("let mut x = 0; { x = 1; x } * 2")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("treats an if-expression in statement position as a statement", () => {
    expect(
      interpretTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; } x"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("selects the else branch of a statement if-expression", () => {
    expect(
      interpretTuff("let mut x = 0; if (false) { x = 1; } else { x = 2; } x"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("keeps an if-expression an expression in initializer position", () => {
    expect(interpretTuff("let y = if (true) 1 else 2; y")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("reports a valueless block branch of a mixed-branch if precisely", () => {
    expect(
      interpretTuff("let mut x = 0; if (true) { x = 1; } else 2 x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 25: if-expression branch has no value (end the block with an expression, or make both branches blocks to use an if-statement)",
    });
  });

  test("evaluates a mixed-branch if whose block branch yields a value", () => {
    expect(interpretTuff("if (true) { 1 } else 2")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("skips an else-less if-statement when the condition is false", () => {
    expect(interpretTuff("let mut x = 0; if (false) { x = 1; } x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("runs an else-less if-statement when the condition is true", () => {
    expect(interpretTuff("let mut x = 0; if (true) { x = 1; } x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("still requires an else branch on an if-expression", () => {
    expect(interpretTuff("let y = if (true) 1; y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 19: expected 'else' after the then branch (add an 'else' branch: 'if (condition) then else other')",
    });
  });

  test("skips an else-less if-statement with an expression then-branch when the condition is false", () => {
    expect(interpretTuff("let mut x = 0; if (false) x = 1; x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("runs an else-less if-statement with an expression then-branch when the condition is true", () => {
    expect(interpretTuff("let mut x = 0; if (true) x = 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("requires a terminating semicolon on an else-less expression then-branch", () => {
    expect(interpretTuff("let mut x = 0; if (false) x = 1 x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 32: expected ';' after the then branch (end the if-statement with ';', or add an 'else' branch: 'if (condition) then else other')",
    });
  });

  test("reports an empty block expression with a validate diagnostic", () => {
    const validated = validateSource("{ }");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("repeats a single-statement while body until the condition is false", () => {
    expect(interpretTuff("let mut x = 0; while (x < 4) x += 1; x")).toEqual({
      ok: true,
      value: 4,
    });
  });

  test("accepts a block as a while body", () => {
    expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual(
      {
        ok: true,
        value: 4,
      },
    );
  });

  test("never runs a while body whose condition is false", () => {
    expect(interpretTuff("let mut x = 0; while (false) x += 1; x")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("yields no value from a while loop, so the tail expression wins", () => {
    expect(
      interpretTuff("let mut x = 0; while (x < 2) { x += 1; } x + 10"),
    ).toEqual({
      ok: true,
      value: 12,
    });
  });

  test("rejects a while body that assigns to a non-mutable variable", () => {
    expect(interpretTuff("let x = 0; while (x < 4) x += 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 25: variable 'x' is not mutable (declare it with 'let mut name = value' to allow reassignment)",
    });
  });

  test("requires a boolean while condition", () => {
    expect(interpretTuff("let mut x = 0; while (1) x += 1; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 15: type mismatch: got int, expected bool (the while loop's condition must be a boolean)",
    });
  });

  test("runs a nested while inside a block body", () => {
    expect(
      interpretTuff(
        "let mut x = 0; while (x < 3) { let mut y = 0; while (y < 2) y += 1; x += 1; } x",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("runs an if-statement with block branches as a while body", () => {
    expect(
      interpretTuff(
        "let mut x = 0; while (x < 4) if (x < 2) { x = x + 1; } else { x = x + 2; } x",
      ),
    ).toEqual({ ok: true, value: 4 });
  });

  test("reads a variable captured into a local inside a block body", () => {
    expect(
      interpretTuff(
        "let mut x = 0; while (x < 2) { let mut t = x; x = t + 1; } x",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("rejects a while loop with no body", () => {
    expect(interpretTuff("while (true)")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: expected a statement after the condition (give the loop a body: a '{ ... }' block or a single statement ending in ';')",
    });
  });

  test("selects the matching arm of a boolean match", () => {
    expect(
      interpretTuff(
        "let x = match (true) { case true => 1; case false => 2; }; x",
      ),
    ).toEqual({ ok: true, value: 1 });
  });

  test("selects the false arm of a boolean match", () => {
    expect(
      interpretTuff("match (false) { case true => 1; case false => 2; }"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("matches an integer subject against literals and a wildcard", () => {
    expect(interpretTuff("match (5) { case 5 => 10; case _ => 0; }")).toEqual({
      ok: true,
      value: 10,
    });
    expect(interpretTuff("match (7) { case 5 => 10; case _ => 0; }")).toEqual({
      ok: true,
      value: 0,
    });
  });

  test("uses a wildcard as the only arm", () => {
    expect(interpretTuff("match (true) { case _ => 42; }")).toEqual({
      ok: true,
      value: 42,
    });
  });

  test("uses a match inside arithmetic", () => {
    expect(
      interpretTuff("1 + match (true) { case true => 2; case false => 3; }"),
    ).toEqual({ ok: true, value: 3 });
  });

  test("rejects a non-exhaustive boolean match", () => {
    expect(interpretTuff("match (true) { case true => 1; }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: match is not exhaustive (cover both 'true' and 'false', or add a '_' case)",
    });
  });

  test("rejects an integer match without a wildcard", () => {
    expect(interpretTuff("match (5) { case 5 => 10; }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: match is not exhaustive (integer matches need a '_' case to cover every value)",
    });
  });

  test("rejects a pattern that does not name the subject's type", () => {
    expect(
      interpretTuff("match (true) { case 1 => 1; case false => 2; }"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 20: type mismatch: got int, expected bool (a match pattern must be a value of the subject's type)",
    });
  });

  test("requires every case body to share a type", () => {
    expect(
      interpretTuff("match (true) { case true => 1; case false => true; }"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 31: type mismatch: got bool, expected int (every case body of a match must share a type)",
    });
  });

  test("requires a semicolon after every case body", () => {
    expect(
      interpretTuff("match (true) { case true => 1 case false => 2; }"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 30: expected ';' after the case body (end every case body with ';')",
    });
  });

  test("matches a variable subject", () => {
    expect(
      interpretTuff("let x = 5; match (x) { case 5 => 1; case _ => 0; }"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("never evaluates a non-matching arm", () => {
    expect(
      interpretTuff("match (false) { case true => 1 / 0; case false => 2; }"),
    ).toEqual({ ok: true, value: 2 });
  });

  test("rejects an empty case list as not exhaustive", () => {
    expect(interpretTuff("match (1) { }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: match is not exhaustive (integer matches need a '_' case to cover every value)",
    });
  });

  test("rejects an identifier where a pattern is required", () => {
    expect(interpretTuff("match (1) { case x => 1; }")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: expected a pattern (a pattern is an integer literal, a boolean literal, or '_')",
    });
  });

  test("lets duplicate patterns fall through to the first match", () => {
    expect(
      interpretTuff(
        "match (true) { case true => 1; case true => 2; case false => 3; }",
      ),
    ).toEqual({ ok: true, value: 1 });
  });

  test("checks an expression's static type with 'is'", () => {
    expect(interpretTuff("true is Bool")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("false is Bool")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("1 is Int")).toEqual({ ok: true, value: 1 });
    // A boolean and an integer share a numeric value, so the check must be
    // resolved by type, not by value.
    expect(interpretTuff("true is Int")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("1 is Bool")).toEqual({ ok: true, value: 0 });
  });

  test("checks a variable's type with 'is'", () => {
    expect(interpretTuff("let x = true; x is Bool")).toEqual({
      ok: true,
      value: 1,
    });
    expect(interpretTuff("let x = 5; x is Int")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("binds 'is' tighter than logical operators", () => {
    // (true is Bool) && false -> false
    expect(interpretTuff("true is Bool && false")).toEqual({
      ok: true,
      value: 0,
    });
    // (1 + 2) is Int -> true
    expect(interpretTuff("1 + 2 is Int")).toEqual({ ok: true, value: 1 });
  });

  test("checks an expression against a list of types with 'is'", () => {
    expect(interpretTuff("1 is Bool | Int")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("true is Int | Bool")).toEqual({ ok: true, value: 1 });
    // Matches only when the operand's type appears in the list.
    expect(interpretTuff("1 is Bool")).toEqual({ ok: true, value: 0 });
    expect(interpretTuff("true is Int | Int")).toEqual({ ok: true, value: 0 });
  });

  test("returns an error when 'is' is followed by a non-type name", () => {
    expect(interpretTuff("true is Foo")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 8: expected a type name after 'is' (name the types being checked: 'Int' and/or 'Bool', separated by '|')",
    });
  });

  test("returns an error when a type list ends without a type name", () => {
    expect(interpretTuff("1 is Int |")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 10: expected a type name after 'is' (name the types being checked: 'Int' and/or 'Bool', separated by '|')",
    });
  });

  test("returns an error for a stray '|' outside a type list", () => {
    expect(interpretTuff("1 | 2")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 2: unexpected '|' (remove the extra tokens or close any open groups)",
    });
  });

  test("sums the elements of an array literal by index", () => {
    expect(
      interpretTuff("let array = [1, 2, 3]; array[0] + array[1] + array[2]"),
    ).toEqual({ ok: true, value: 6 });
  });

  test("reads a single element from an array", () => {
    expect(interpretTuff("let a = [1, 2, 3]; a[1]")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("binds indexing tighter than arithmetic", () => {
    expect(interpretTuff("let a = [1, 2]; a[0] * 2")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("indexes into a boolean array", () => {
    expect(interpretTuff("let a = [true, false]; a[0]")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("compares two indexed values", () => {
    expect(interpretTuff("let a = [1, 2]; a[0] < a[1]")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("yields an empty array from an empty literal", () => {
    expect(interpretTuff("let a = []; a")).toEqual({ ok: true, value: [] });
  });

  test("rejects an array literal whose elements differ in type", () => {
    expect(interpretTuff("let a = [1, true]; a")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: type mismatch: got bool, expected int (every element of an array literal must share a type)",
    });
    const validated = validateSource("let a = [1, true]; a");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects an out-of-bounds array index", () => {
    expect(interpretTuff("let a = [1, 2]; a[5]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: array index out of bounds (use an index between 0 and one less than the array's length)",
    });
  });

  test("rejects a negative array index", () => {
    expect(interpretTuff("let a = [1, 2]; a[-1]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: array index out of bounds (use an index between 0 and one less than the array's length)",
    });
  });

  test("rejects a non-integer array index", () => {
    expect(interpretTuff("let a = [1, 2]; a[true]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 17: type mismatch: got bool, expected int (an array index must be an integer)",
    });
    const validated = validateSource("let a = [1, 2]; a[true]");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects indexing a non-array value", () => {
    expect(interpretTuff("let x = 5; x[0]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: type mismatch: got int, expected array<int> (only arrays may be indexed)",
    });
    const validated = validateSource("let x = 5; x[0]");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects an array literal whose elements are arrays", () => {
    expect(interpretTuff("let a = [[1, 2], [3, 4]]; a[1][0]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 9: array elements cannot be arrays (use only integers or booleans as array elements)",
    });
    const validated = validateSource("let a = [[1, 2], [3, 4]]; a[1][0]");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("sums an array declared with an [Element; Length] annotation", () => {
    expect(
      interpretTuff(
        "let array : [Int; 3] = [1, 2, 3]; array[0] + array[1] + array[2]",
      ),
    ).toEqual({ ok: true, value: 6 });
  });

  test("rejects an array annotation whose element type mismatches the initializer", () => {
    expect(interpretTuff("let a : [Bool; 2] = [1, 2]; a")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got array<int>, expected array<bool, 2> (the initializer's type must match the declared type)",
    });
    const validated = validateSource("let a : [Bool; 2] = [1, 2]; a");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects an array annotation that names a non-type element", () => {
    expect(interpretTuff("let a : [Foo; 2] = [1, 2]; a")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 9: expected a type name after ':' (name the expected type: 'Int' or 'Bool')",
    });
  });

  test("rejects an array annotation missing the ';' between element and length", () => {
    expect(interpretTuff("let a : [Int 2] = [1, 2]; a")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 13: expected ';' after the element type, found integer literal \"2\" (separate the element type and length with ';')",
    });
  });

  test("rejects an if-expression whose branches differ in declared array length", () => {
    expect(
      interpretTuff(
        "let a : [Int; 3] = [1,2,3]; let b = [1,2,3,4]; if (true) a else b",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 47: type mismatch: got array<int>, expected array<int, 3> (both branches of an if-expression must share a type)",
    });
    const validated = validateSource(
      "let a : [Int; 3] = [1,2,3]; let b = [1,2,3,4]; if (true) a else b",
    );
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects reassigning an annotated array to a different declared length", () => {
    expect(
      interpretTuff("let mut a : [Int; 3] = [1,2,3]; a = [1,2,3,4,5]; a"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 32: type mismatch: got array<int>, expected array<int, 3> (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
    const validated = validateSource(
      "let mut a : [Int; 3] = [1,2,3]; a = [1,2,3,4,5]; a",
    );
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("interprets a fixed-width integer literal", () => {
    expect(interpretTuff("3U8")).toEqual({ ok: true, value: 3 });
  });

  test("rejects a suffixed literal that exceeds its width's range", () => {
    expect(interpretTuff("300U8")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: 300 does not fit in U8 (a U8 holds values from 0 to 255)",
    });
  });

  test("rejects an unknown integer width suffix", () => {
    expect(interpretTuff("3Z9")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 1: unknown integer width 'Z9' (use one of U8, U16, U32, U64, I8, I16, I32, or I64)",
    });
  });

  test("applies integer widening rules to arithmetic", () => {
    expect(interpretTuff("3U8 + 4")).toEqual({ ok: true, value: 7 });
    expect(interpretTuff("3I8 + 4I16")).toEqual({ ok: true, value: 7 });
    expect(interpretTuff("3U8 + 3I8")).toEqual({ ok: true, value: 6 });
    expect(interpretTuff("3U64 + 3I64")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: no common type for u64 and i64 (these integer widths cannot be combined in arithmetic)",
    });
  });

  test("rejects negating an unsigned width but keeps signed and plain", () => {
    expect(interpretTuff("-3U8")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: cannot negate u8 (unsigned integers have no negative values)",
    });
    expect(interpretTuff("-3I8")).toEqual({ ok: true, value: -3 });
    expect(interpretTuff("-3")).toEqual({ ok: true, value: -3 });
  });

  test("treats a fixed-width integer as a subtype of Int", () => {
    expect(interpretTuff("let x : Int = 3U8; x")).toEqual({
      ok: true,
      value: 3,
    });
    expect(interpretTuff("3U8 is Int")).toEqual({ ok: true, value: 1 });
    expect(interpretTuff("let x : U8 = 3; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 0: type mismatch: got int, expected u8 (the initializer's type must match the declared type)",
    });
  });

  test("compares, indexes, and matches across integer widths", () => {
    expect(interpretTuff("3U8 == 4")).toEqual({ ok: true, value: 0 });
    expect(
      interpretTuff("let a : [U8; 3] = [1U8,2U8,3U8]; a[0]+a[1]+a[2]"),
    ).toEqual({ ok: true, value: 6 });
    expect(
      interpretTuff("let x = match (3) { case 3U8 => 1; case _ => 2; }; x"),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 25: type mismatch: got u8, expected int (a match pattern must be a value of the subject's type)",
    });
  });
});
