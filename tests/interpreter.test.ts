import { expect, test } from "bun:test";
import { interpretTuff } from "../index";

test('interpretTuff("1") returns Ok(1)', () => {
  expect(interpretTuff("1")).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("1 + 2") returns Ok(3)', () => {
  expect(interpretTuff("1 + 2")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff rejects empty and non-digit source", () => {
  expect(interpretTuff("").ok).toBe(false);
  expect(interpretTuff("1a").ok).toBe(false);
  expect(interpretTuff("-1")).toEqual({ ok: true, value: -1 });
});

test("interpretTuff does not limit the exit code", () => {
  expect(interpretTuff("256")).toEqual({ ok: true, value: 256 });
  expect(interpretTuff("1 - 2")).toEqual({ ok: true, value: -1 });
});

test("interpretTuff groups with parentheses", () => {
  expect(interpretTuff("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
  expect(interpretTuff("(1 + 2").ok).toBe(false);
  expect(interpretTuff("1 + 2)").ok).toBe(false);
});

test("interpretTuff groups with braces", () => {
  expect(interpretTuff("{ 2 + 3 } * 4")).toEqual({ ok: true, value: 20 });
  expect(interpretTuff("{ 2 + 3").ok).toBe(false);
  expect(interpretTuff("(2 + 3}").ok).toBe(false);
});

test("interpretTuff points a mismatched closer back to its opener", () => {
  expect(interpretTuff("{ 1 )")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 4,
      message: "Expected '}' to close the group opened at position 0, but found a different token.",
      context: "the group opened at position 0",
      why: "A group must end with its matching bracket, so '}' is required before the next token.",
      fix: "Add '}' where the group should end, or remove the unmatched opener.",
    },
  });
});

test("interpretTuff accepts 1000 nested braces and rejects 1001", () => {
  const nest = (n: number) => "{".repeat(n) + "1" + "}".repeat(n);
  expect(interpretTuff(nest(1000))).toEqual({ ok: true, value: 1 });
  expect(interpretTuff(nest(1001)).ok).toBe(false);
});

test("interpretTuff returns an error instead of throwing on deep nesting", () => {
  const deep = "(".repeat(100000) + "1" + ")".repeat(100000);
  expect(interpretTuff(deep).ok).toBe(false);
});

test("interpretTuff accepts 1000 nested parentheses and rejects 1001", () => {
  const nest = (n: number) => "(".repeat(n) + "1" + ")".repeat(n);
  expect(interpretTuff(nest(1000))).toEqual({ ok: true, value: 1 });
  expect(interpretTuff(nest(1001)).ok).toBe(false);
});

test("interpretTuff applies precedence and integer division", () => {
  expect(interpretTuff("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
  expect(interpretTuff("7 / 2")).toEqual({ ok: true, value: 3 });
  expect(interpretTuff("1 / 0").ok).toBe(false);
});

test("interpretTuff returns overflow outside the safe integer range", () => {
  expect(interpretTuff("9007199254740991")).toEqual({ ok: true, value: 9007199254740991 });
  expect(interpretTuff("9007199254740992").ok).toBe(false);
  expect(interpretTuff("1000000000 * 1000000000 * 1000000000").ok).toBe(false);
  expect(interpretTuff("9".repeat(400)).ok).toBe(false);
});

test("interpretTuff overflow message names the operation and its operands", () => {
  expect(interpretTuff("9007199254740991 + 1")).toMatchObject({
    ok: false,
    error: { kind: "overflow", position: 17, message: expect.stringContaining("9007199254740991 + 1") },
  });
});

test("every error has a kind, a position, a message and a fix", () => {
  const bad = ["", "1a", "(1", "{1)", ")", "1 1", "1 / 0", "9".repeat(400), "9007199254740991 + 1"];

  for (const source of bad) {
    const result = interpretTuff(source);
    expect(result.ok).toBe(false);
    if (result.ok) continue;
    expect(typeof result.error.kind).toBe("string");
    if (result.error.kind !== "module") expect(Number.isInteger(result.error.position)).toBe(true);
    expect(result.error.message.length).toBeGreaterThan(0);
    expect(result.error.fix.length).toBeGreaterThan(0);
  }
});

test("interpretTuff binds let names inside braces", () => {
  expect(interpretTuff("{ let x = 2 + 3; x } * 4")).toEqual({ ok: true, value: 20 });
  expect(interpretTuff("{ let x = 1; { x } }")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("{ let x = 1; { let x = 2; x } }")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff rejects invalid let declarations and undeclared names", () => {
  expect(interpretTuff("{ y }").ok).toBe(false);
  expect(interpretTuff("{ let x = 2; }").ok).toBe(false);
  expect(interpretTuff("{ let x = 1; let x = 2; x }").ok).toBe(false);
  expect(interpretTuff("{ 1; 2 }").ok).toBe(false);
  expect(interpretTuff("{ let = 1; 1 }").ok).toBe(false);
  expect(interpretTuff("{ let x 1; x }").ok).toBe(false);
  expect(interpretTuff("{ let x = 1 x }").ok).toBe(false);
});

test("interpretTuff names the undeclared identifier and rejects reassignment", () => {
  const undeclared = interpretTuff("{ y }");
  expect(undeclared.ok).toBe(false);
  if (!undeclared.ok) expect(undeclared.error.message).toContain('"y"');
  expect(interpretTuff("{ let x = 1; x = 2; x }").ok).toBe(false);
  expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff accepts let declarations at the top level", () => {
  expect(interpretTuff("let y = { let x = 2 + 3; x } * 4; y")).toEqual({ ok: true, value: 20 });
  expect(interpretTuff("let x = 1; x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let x = 1;").ok).toBe(false);
});

test("interpretTuff assigns to let mut names, including from an inner block", () => {
  expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let mut x = 0; let y = { x = 1; 2 }; x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("x = 1; x").ok).toBe(false);
  expect(interpretTuff("let mut x = 0; x = 1 x").ok).toBe(false);
});

test("interpretTuff assigns the innermost binding of a name", () => {
  expect(interpretTuff("let x = 0; { let mut x = 1; x = 2; x }")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("let mut x = 0; { let x = 5; x = 1; x }").ok).toBe(false);
  expect(interpretTuff("let mut x = 0; x = 1;").ok).toBe(false);
  expect(interpretTuff("let mut = 1; 1").ok).toBe(false);
});

test("interpretTuff reads and writes through references", () => {
  expect(interpretTuff("let x = 1; let y = &x; *y")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let mut x = 1; let y = &x; x = 2; *y")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("let mut x = 1; let y = &mut x; *y = 2; x")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff rejects misuse of references", () => {
  expect(interpretTuff("let x = 1; let y = &mut x;").ok).toBe(false);
  expect(interpretTuff("let x = 1; let y = &x; *y = 2; x").ok).toBe(false);
  expect(interpretTuff("let x = 1; let y = &x; y").ok).toBe(false);
  expect(interpretTuff("let x = 1; *x").ok).toBe(false);
  expect(interpretTuff("let x = 1; let y = &x; let z = &y; *z").ok).toBe(false);
  expect(interpretTuff("let y = &z; y").ok).toBe(false);
  expect(interpretTuff("let mut x = 1; let mut y = &x; y = 2; y").ok).toBe(false);
  expect(interpretTuff("&x").ok).toBe(false);
});

test("interpretTuff explains that & is only valid in a let declaration", () => {
  const result = interpretTuff("&x");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("let");
});

test("interpretTuff keeps a reference bound to its target when a name is shadowed", () => {
  expect(interpretTuff("let x = 1; let y = &x; { let x = 2; *y }")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff returns a boolean result as an exit code of 1 or 0", () => {
  expect(interpretTuff("let x = true; x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("false")).toEqual({ ok: true, value: 0 });
  expect(interpretTuff("let mut b = true; let r = &mut b; *r = false; b")).toEqual({ ok: true, value: 0 });
  expect(interpretTuff("let b = true; let r = &b; *r")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff compares numbers and booleans with comparison and logic operators", () => {
  expect(interpretTuff("1 < 2")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("1 == 1")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("true == false")).toEqual({ ok: true, value: 0 });
  expect(interpretTuff("1 != 2 && 2 >= 2")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("!false")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("1 < 2 && 3 > 2 || false")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("false || false")).toEqual({ ok: true, value: 0 });
});

test("interpretTuff rejects mixed types in arithmetic, comparisons and logic", () => {
  expect(interpretTuff("true + 1").ok).toBe(false);
  expect(interpretTuff("1 && true").ok).toBe(false);
  expect(interpretTuff("!1").ok).toBe(false);
  expect(interpretTuff("1 == true").ok).toBe(false);
  expect(interpretTuff("true < false").ok).toBe(false);
  expect(interpretTuff("1 | 2").ok).toBe(false);
  expect(interpretTuff("let mut b = true; b = 1; b").ok).toBe(false);
  expect(interpretTuff("let b = true; let r = &b; *r + 1").ok).toBe(false);
});

test("interpretTuff names a boolean keyword that is used as a name", () => {
  expect(interpretTuff("let true = 1; 1")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 4,
      message: 'Expected a name after "let".',
      context: 'the keyword "true" where a name should follow "let"',
      why: "A declaration binds a name, and only a name made of letters, digits and underscores can be bound.",
      fix: 'Write a name made of letters, digits and underscores, not starting with a digit, between "let" and "=".',
    },
  });
});

test("interpretTuff reports an error on either side of && and ||", () => {
  expect(interpretTuff("false && 1").ok).toBe(false);
  expect(interpretTuff("true || 1").ok).toBe(false);
  expect(interpretTuff("1 < 2 < 3").ok).toBe(false);
});

test("interpretTuff selects a conditional branch and evaluates only that branch", () => {
  expect(interpretTuff("let x = if (true) 2 else 3; x")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("if (false) 1 / 0 else 3")).toEqual({ ok: false, error: { kind: "division-by-zero", position: 13, message: "The divisor is zero, and division by zero is undefined.", context: 'the "/" operator at position 13 with a divisor of 0', why: "A quotient needs a non-zero divisor, because no number multiplied by zero gives a non-zero dividend.", fix: "Change the divisor to a non-zero number." } });
  expect(interpretTuff("let mut x = 0; let y = if (true) 1 else { x = 1; 0 }; x")).toEqual({ ok: true, value: 0 });
});

test("interpretTuff rejects a conditional with a non-boolean condition, mismatched branches, or no else", () => {
  expect(interpretTuff("if (1) 2 else 3").ok).toBe(false);
  expect(interpretTuff("if (true) 1 else true").ok).toBe(false);
  expect(interpretTuff("if (true) 1").ok).toBe(false);
});

test("interpretTuff runs a braced statement that has no value", () => {
  expect(interpretTuff("let mut x = 0; { x = 1; } x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let mut x = 0; {{{ x = 1; }}} x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let mut x = 0; { x = 1; 5 } x").ok).toBe(false);
  expect(interpretTuff("{ 1; }")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 2,
      message: "A block that is a statement ends with an expression.",
      context: "the expression at position 2",
      why: "A block used as a statement produces no value, so a final expression inside it would have nowhere to go.",
      fix: 'Remove the expression, or declare it with "let name = ...;" inside the block.',
    },
  });
  expect(interpretTuff("let x = 1; { let x = 2; } x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let mut x = 1; { x = 2; } x")).toEqual({ ok: true, value: 2 });
  expect(interpretTuff("let mut x = 0; let y = if (true) { { x = 1; } 2 } else 3; x")).toEqual({ ok: true, value: 1 });
  const nested = (n: number) => "let mut x = 0; " + "{".repeat(n) + "x = 1;" + "}".repeat(n) + " x";
  expect(interpretTuff(nested(1000))).toEqual({ ok: true, value: 1 });
  expect(interpretTuff(nested(1001)).ok).toBe(false);
});

test("interpretTuff runs an if statement whose branches are both statement blocks", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; } x")).toEqual({ ok: true, value: 1 });
  expect(interpretTuff("let mut x = 0; if (false) { x = 1; } else { x = 2; } x")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff rejects an if statement whose branches mix a statement block and an expression", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 1; } else 2; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 15,
      message: 'The branches of "if" mix a statement block with an expression.',
      context: 'the "if" at position 15, whose branches are a statement block and an expression',
      why: "An if used as a statement produces no value, so an expression branch would have its value thrown away.",
      fix: 'Make both branches statement blocks that end with ";", or make both branches expressions without a block statement.',
    },
  });
});

test("interpretTuff adds a value to a let mut number with +=", () => {
  expect(interpretTuff("let mut x = 1; x += 2; x")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff subtracts a value from a let mut number with -=", () => {
  expect(interpretTuff("let mut x = 5; x -= 2; x")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff multiplies a let mut number with *=", () => {
  expect(interpretTuff("let mut x = 3; x *= 4; x")).toEqual({ ok: true, value: 12 });
});

test("interpretTuff divides a let mut number with /=", () => {
  expect(interpretTuff("let mut x = 12; x /= 4; x")).toEqual({ ok: true, value: 3 });
});

test("interpretTuff rejects += with a boolean value", () => {
  const error = { kind: "invalid-source" as const, position: 15, message: '"+=" on "x" combines a boolean, but it can only combine a number.', context: 'the "+=" on "x" at position 15', why: '"+=" combines its value with the name, so the value after it must be a number.', fix: 'Write a number after "x +=", such as x += 1;.' };
  expect(interpretTuff("let mut x = 1; x += true; x")).toEqual({ ok: false, error });
  expect(interpretTuff("let mut x = 1; x += 1 == 1; x")).toEqual({ ok: false, error });
});

test("interpretTuff rejects -= with a boolean value", () => {
  const error = { kind: "invalid-source" as const, position: 15, message: '"-=" on "x" combines a boolean, but it can only combine a number.', context: 'the "-=" on "x" at position 15', why: '"-=" combines its value with the name, so the value after it must be a number.', fix: 'Write a number after "x -=", such as x -= 1;.' };
  expect(interpretTuff("let mut x = 1; x -= true; x")).toEqual({ ok: false, error });
});

test("interpretTuff rejects *= with a boolean value", () => {
  const error = { kind: "invalid-source" as const, position: 15, message: '"*=" on "x" combines a boolean, but it can only combine a number.', context: 'the "*=" on "x" at position 15', why: '"*=" combines its value with the name, so the value after it must be a number.', fix: 'Write a number after "x *=", such as x *= 1;.' };
  expect(interpretTuff("let mut x = 1; x *= true; x")).toEqual({ ok: false, error });
});

test("interpretTuff rejects /= with a boolean value", () => {
  const error = { kind: "invalid-source" as const, position: 15, message: '"/=" on "x" combines a boolean, but it can only combine a number.', context: 'the "/=" on "x" at position 15', why: '"/=" combines its value with the name, so the value after it must be a number.', fix: 'Write a number after "x /=", such as x /= 1;.' };
  expect(interpretTuff("let mut x = 1; x /= true; x")).toEqual({ ok: false, error });
});

test("interpretTuff rejects += on a boolean", () => {
  expect(interpretTuff("let mut b = true; b += 1; b")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 18,
      message: 'Name "b" holds a boolean, so "+=" cannot combine with it.',
      context: 'the "+=" on "b" at position 18',
      why: '"+=" combines a number with the name, and a boolean is not a number.',
      fix: 'Assign a boolean with "b = ...;", or use "+=" only on a name that holds a number.',
    },
  });
});

test("interpretTuff rejects -= on a boolean", () => {
  expect(interpretTuff("let mut b = true; b -= 1; b")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 18,
      message: 'Name "b" holds a boolean, so "-=" cannot combine with it.',
      context: 'the "-=" on "b" at position 18',
      why: '"-=" combines a number with the name, and a boolean is not a number.',
      fix: 'Assign a boolean with "b = ...;", or use "-=" only on a name that holds a number.',
    },
  });
});

test("interpretTuff rejects *= on a boolean", () => {
  expect(interpretTuff("let mut b = true; b *= 1; b")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 18,
      message: 'Name "b" holds a boolean, so "*=" cannot combine with it.',
      context: 'the "*=" on "b" at position 18',
      why: '"*=" combines a number with the name, and a boolean is not a number.',
      fix: 'Assign a boolean with "b = ...;", or use "*=" only on a name that holds a number.',
    },
  });
});

test("interpretTuff rejects /= on a boolean", () => {
  expect(interpretTuff("let mut b = true; b /= 1; b")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 18,
      message: 'Name "b" holds a boolean, so "/=" cannot combine with it.',
      context: 'the "/=" on "b" at position 18',
      why: '"/=" combines a number with the name, and a boolean is not a number.',
      fix: 'Assign a boolean with "b = ...;", or use "/=" only on a name that holds a number.',
    },
  });
});
