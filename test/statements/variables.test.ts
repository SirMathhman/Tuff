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

  test("reads a variable through a 'this' reference", () => {
    expect(interpretTuff("let x = 1; this.x")).toEqual({ ok: true, value: 1 });
  });

  test("lets a 'this' reference participate in expressions", () => {
    expect(interpretTuff("let x = 1; this.x + 1")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("evaluates a bare 'this' to a snapshot of the bindings in scope", () => {
    expect(interpretTuff("let x = 1; let y = 2; this.x + this.y")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("returns a scope snapshot from a self-typed function", () => {
    expect(
      interpretTuff("fn Stub() : Stub => { let x = 1; this } Stub().x"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("rejects reading a variable declared after a 'this' snapshot", () => {
    expect(interpretTuff("let x = 1; let s = this; let y = 2; s.y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 37: no variable 'y' in scope (name a variable declared before the 'this' snapshot)",
    });
    const validated = validateSource("let x = 1; let s = this; let y = 2; s.y");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("reads a parameter off a self-typed result from a forward call", () => {
    expect(
      interpretTuff("fn A() : Int => B(5).y; fn B(y : Int) : B => { this }; A()"),
    ).toEqual({ ok: true, value: 5 });
  });

  test("freezes each 'this' snapshot at its own point in the program", () => {
    // The earlier snapshot lacks 'y'; the later one has it.
    expect(interpretTuff("let x = 1; let a = this; let y = 2; let b = this; a.y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 51: no variable 'y' in scope (name a variable declared before the 'this' snapshot)",
    });
    expect(interpretTuff("let x = 1; let a = this; let y = 2; let b = this; b.y")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("rejects a 'this.' with no variable name", () => {
    expect(interpretTuff("let x = 1; this.")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 16: expected a variable name after 'this.' (name the variable to read: 'this.x')",
    });
  });

  test("resolves a 'this' reference against the current scope", () => {
    expect(interpretTuff("let x = 1; this.y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 11: undefined variable 'y' (declare it with 'let name = value' before using it)",
    });
    const validated = validateSource("let x = 1; this.y");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("assigns to a mutable variable through a 'this' reference", () => {
    expect(interpretTuff("let mut x = 0; this.x = 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("applies a compound operator through a 'this' reference", () => {
    expect(interpretTuff("let mut x = 0; this.x += 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("writes a struct field through a 'this' reference", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let mut p = P { x : 1 }; this.p.x = 2; this.p.x",
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  test("rejects a struct-field write through a 'this' reference when the binding is not mutable", () => {
    expect(
      interpretTuff(
        "struct P { mut x : Int } let p = P { x : 1 }; this.p.x = 2; this.p.x",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 52: variable 'p' is not mutable (declare it with 'let mut name = value' to allow its fields to be written)",
    });
  });

  test("writes an array element through a 'this' reference", () => {
    expect(
      interpretTuff(
        "let mut a : [Int; 3] = [1, 2, 3]; this.a[0] = 9; this.a[0]",
      ),
    ).toEqual({ ok: true, value: 9 });
  });

  test("rejects an array-element write through a 'this' reference when the binding is not mutable", () => {
    expect(
      interpretTuff(
        "let a : [Int; 3] = [1, 2, 3]; this.a[0] = 9; this.a[0]",
      ),
    ).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 36: variable 'a' is not mutable (declare it with 'let mut name = value' to allow its elements to be written)",
    });
  });

  test("reads a top-level variable through a 'global.this' reference", () => {
    expect(interpretTuff("let x = 1; global.this.x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("lets a 'global.this' reference participate in expressions", () => {
    expect(interpretTuff("let x = 1; global.this.x + 1")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("evaluates a bare 'global.this' to a snapshot of the top-level bindings", () => {
    expect(interpretTuff("let x = 1; let y = 2; global.this.x + global.this.y")).toEqual({
      ok: true,
      value: 3,
    });
  });

  test("reads the live top-level value through 'global.this' where a 'this' snapshot is frozen", () => {
    expect(interpretTuff("let mut x = 1; let s = this; x = 2; s.x")).toEqual({
      ok: true,
      value: 1,
    });
    expect(interpretTuff("let mut x = 1; let s = this; x = 2; global.this.x")).toEqual({
      ok: true,
      value: 2,
    });
  });

  test("assigns to a mutable top-level variable through a 'global.this' reference", () => {
    expect(interpretTuff("let mut x = 0; global.this.x = 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("applies a compound operator through a 'global.this' reference", () => {
    expect(interpretTuff("let mut x = 0; global.this.x += 1; x")).toEqual({
      ok: true,
      value: 1,
    });
  });

  test("rejects reading an undeclared variable through a 'global.this' reference", () => {
    expect(interpretTuff("let x = 1; global.this.y")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 11: undefined variable 'y' (declare it at the top level with 'let name = value' before using it)",
    });
    const validated = validateSource("let x = 1; global.this.y");
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.error.kind).toBe("validate");
    }
  });

  test("rejects a write through a 'global.this' reference when the binding is not mutable", () => {
    expect(interpretTuff("let x = 1; global.this.x = 2; x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 23: variable 'x' is not mutable (declare it with 'let mut name = value' to allow reassignment)",
    });
  });

  test("returns the named function's own frame from a 'NAME.this' reference", () => {
    expect(
      interpretTuff("fn Stub() : Stub => { let x = 1; Stub.this } Stub().x"),
    ).toEqual({ ok: true, value: 1 });
  });

  test("reaches an outer function's frame from a nested function via 'NAME.this'", () => {
    // A bare 'this' inside 'add' would be typed as 'add's own scope;
    // 'List.this' disambiguates by naming the outer function.
    expect(
      interpretTuff(
        "fn List() : Int => { fn add(a : Int) : Int => { List.this.b + a }; let b = 4; add(1) } List()",
      ),
    ).toEqual({ ok: true, value: 5 });
  });

  test("rejects a 'NAME.this' reference when the named function has no running frame", () => {
    expect(interpretTuff("fn Stub() : Int => { 1 } Stub.this.x")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 25: no running frame of 'Stub' ('NAME.this' needs the named function to be executing right now)",
    });
  });

  test("rejects 'this' as a reserved keyword in declaration positions", () => {
    expect(interpretTuff("let this = 1; this")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 4: 'this' is a reserved keyword (choose another name; 'this' names the current scope)",
    });
    expect(interpretTuff("struct S { this : Int } S { this : 1 }.this")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 11: 'this' is a reserved keyword (choose another field name; 'this' names the current scope)",
    });
    expect(interpretTuff("fn this() : Int => { 1 } this()")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 3: 'this' is a reserved keyword (choose another name; 'this' names the current scope)",
    });
    expect(interpretTuff("fn f(this : Int) : Int => { 1 } f(1)")).toEqual({
      ok: false,
      error:
        "invalid Tuff source at position 5: 'this' is a reserved keyword (choose another parameter name; 'this' names the current scope)",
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

  test("chains method calls on a function-scope snapshot", () => {
    const source = `fn Counter() : Counter => {
  let mut value = 0;

  fn increment() : Counter => {
    value += 1;
    Counter.this
  }

  this
}

Counter().increment().increment().value`;
    expect(interpretTuff(source)).toEqual({ ok: true, value: 2 });
  });

  test("returns another function's scope from a nested function", () => {
    const source = `fn Outer() : Outer => {
  let mut count = 1;

  fn Inner() : Outer => {
    count += 4;
    Outer.this
  }

  Inner()
}

Outer().count`;
    expect(interpretTuff(source)).toEqual({ ok: true, value: 5 });
  });

  test("rejects a return type naming an unknown function", () => {
    const source = "fn f() : g => { 1 }";
    expect(interpretTuff(source).ok).toBe(false);
  });
});
