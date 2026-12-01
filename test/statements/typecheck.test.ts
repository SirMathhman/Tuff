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

  test("writes a mutable array element and reads it back", () => {
    expect(interpretTuff("let mut x = [0]; x[0] = 1; x[0]")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("updates an array element with a compound operator", () => {
    expect(interpretTuff("let mut x = [0]; x[0] += 1; x[0]")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("writes an element of an array field through a chain", () => {
    expect(
      interpretTuff(
        "struct A { xs : [Int; 3] } let mut a = A { xs : [1, 2, 3] }; a.xs[0] = 9; a.xs[0] + a.xs[1] + a.xs[2]",
      ),
    ).toEqual({ ok: true, value: 14 });
  });

  test("writes an array element inside a while body", () => {
    expect(
      interpretTuff(
        "let mut x = [0, 0]; let mut i = 0; while (i < 2) { x[i] = i + 1; i += 1; } x[0] + x[1]",
      ),
    ).toEqual({ ok: true, value: 3 });
  });

  test("writes a captured array element from a function body", () => {
    expect(
      interpretTuff(
        "let mut x = [0]; fn bump() : Int => { x[0] = 9; x[0] }; bump()",
      ),
    ).toEqual({ ok: true, value: 9 });
  });

  test("rejects an element write on a non-mutable binding", () => {
    expect(interpretTuff("let x = [0]; x[0] = 1; x[0]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 14: variable 'x' is not mutable (declare it with 'let mut name = value' to allow its elements to be written)",
    });
    const validated = validateSource("let x = [0]; x[0] = 1; x[0]");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects an element write on a non-array target", () => {
    expect(interpretTuff("let n = 5; n[0] = 1;")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 12: cannot write an element of int (only array values have elements that can be written)",
    });
    const validated = validateSource("let n = 5; n[0] = 1;");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects a non-integer index in an element write", () => {
    expect(interpretTuff("let mut x = [0]; x[true] = 1; x[0]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 18: type mismatch: got bool, expected int (an array index must be an integer)",
    });
    const validated = validateSource("let mut x = [0]; x[true] = 1; x[0]");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects an element write whose value mismatches the element type", () => {
    expect(interpretTuff("let mut x = [0]; x[0] = true; x[0]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 18: type mismatch: got bool, expected int (booleans cannot be used in arithmetic or assigned to integer variables)",
    });
    const validated = validateSource("let mut x = [0]; x[0] = true; x[0]");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects an out-of-bounds element write", () => {
    expect(interpretTuff("let mut x = [0]; x[5] = 1; x[0]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 18: array index out of bounds (use an index between 0 and one less than the array's length)",
    });
  });

  test("reports a missing ']' in an element write without scanning past the end", () => {
    expect(interpretTuff("let mut x = [0]; x[0 = 1]")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 21: expected ']' (add a matching closing bracket after the index expression)",
    });
  });
});
