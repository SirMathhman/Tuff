import { describe, expect, test } from "bun:test";
import { interpretTuff, lex, parse, validate } from "../../src/index.ts";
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
});
