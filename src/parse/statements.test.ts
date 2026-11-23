import { expect, test } from "bun:test";
import { interpretTuff } from "../index.ts";
import { ok } from "../errors.ts";
import { expectErrorKind } from "../test-support.ts";

test("interpretTuff inner let shadows an outer name and the outer value is restored", () => {
  expect(
    interpretTuff("{ let x = 1; let y = { let x = 2; x }; x + y }"),
  ).toEqual(ok(3));
});

test("interpretTuff('let x = 1; let x = 2; x') returns Ok(2)", () => {
  expect(interpretTuff("let x = 1; let x = 2; x")).toEqual(ok(2));
});

test("interpretTuff('{ let x = 2; }') returns Ok(0), a program made only of statements", () => {
  expect(interpretTuff("{ let x = 2; }")).toEqual(ok(0));
});

test("interpretTuff('let mut x = 0; { x = 1; }') returns Ok(0), a program made only of statements", () => {
  expect(interpretTuff("let mut x = 0; { x = 1; }")).toEqual(ok(0));
});

test("interpretTuff inner shadowing across blocks returns Ok(20)", () => {
  expect(
    interpretTuff("let a = 1; let b = a + 1; { let a = b * 10; a }"),
  ).toEqual(ok(20));
});

test("interpretTuff block scope does not leak", () => {
  expectErrorKind("{ let x = 1; x } + x", "UndefinedName");
});

test("interpretTuff('let x=2; x') returns Ok(2)", () => {
  expect(interpretTuff("let x=2; x")).toEqual(ok(2));
});

test("interpretTuff('let mut x = 0; x = 1; x') returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 0; x = 1; x")).toEqual(ok(1));
});

test("interpretTuff('let mut x = 0; { x = 1; } x') returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 0; { x = 1; } x")).toEqual(ok(1));
});

test("interpretTuff inner let bindings in a statement block are discarded", () => {
  expect(interpretTuff("let mut x = 0; { let mut x = 5; x = 1; } x")).toEqual(
    ok(0),
  );
});

test("interpretTuff a statement block followed by a name is a statement block", () => {
  expect(interpretTuff("let mut x = 0; { x = 1; } x + 1")).toEqual(ok(2));
});

test("interpretTuff a block followed by an operator is a value", () => {
  expect(interpretTuff("{ let x = 2; x } * 4")).toEqual(ok(8));
});

test("interpretTuff assigning to a plain let inside a block is an ImmutableAssignment error", () => {
  expectErrorKind("let x = 1; { x = 2; } x", "ImmutableAssignment");
});

test("interpretTuff('if (true) 2 else 3') returns Ok(2)", () => {
  expect(interpretTuff("if (true) 2 else 3")).toEqual(ok(2));
});

test("interpretTuff('if (false) 2 else 3') returns Ok(3)", () => {
  expect(interpretTuff("if (false) 2 else 3")).toEqual(ok(3));
});

test("interpretTuff('if (2) 1 else 0') is a TypeMismatch error", () => {
  expectErrorKind("if (2) 1 else 0", "TypeMismatch");
});

test("interpretTuff('let b = true; if (b) 1 else 2') returns Ok(1)", () => {
  expect(interpretTuff("let b = true; if (b) 1 else 2")).toEqual(ok(1));
});

test("interpretTuff('let mut x = 0; if (true) { x = 1; } else { x = 2; } x') returns Ok(1)", () => {
  expect(
    interpretTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; } x"),
  ).toEqual(ok(1));
});

test("interpretTuff ending in an if statement with statement branches returns Ok(0)", () => {
  expect(
    interpretTuff("let mut x = 0; if (true) { x = 1; } else { x = 2; }"),
  ).toEqual(ok(0));
});

test("interpretTuff an if with statement branches followed by an operator is an InvalidTerm error", () => {
  expectErrorKind(
    "let mut x = 0; if (true) { x = 1; } else { x = 2; } + 1",
    "InvalidTerm",
  );
});

test("interpretTuff a statement block followed by an if statement returns Ok(2)", () => {
  expect(
    interpretTuff(
      "let mut x = 0; { x = 1; } if (true) { x = 2; } else { x = 3; } x",
    ),
  ).toEqual(ok(2));
});

test("interpretTuff('let mut x = 0; if (false) { x = 1; } x') returns Ok(0)", () => {
  expect(interpretTuff("let mut x = 0; if (false) { x = 1; } x")).toEqual(
    ok(0),
  );
});

test("interpretTuff a block whose first statement is an if returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 0; { if (true) { x = 1; } } x")).toEqual(
    ok(1),
  );
});

test("interpretTuff: a comparison as an if condition returns Ok(5)", () => {
  expect(interpretTuff("let b = 3 >= 3; if (b) 5 else 6")).toEqual(ok(5));
});

test("interpretTuff: a block with logical operators returns Ok(1)", () => {
  expect(interpretTuff("{ let x = true; !x || x }")).toEqual(ok(1));
});

test("interpretTuff: else-if still works and returns Ok(2)", () => {
  expect(interpretTuff("if (false) 1 else if (true) 2 else 3")).toEqual(ok(2));
});

test("interpretTuff: a string in a let binding compares equal", () => {
  expect(interpretTuff("let c = 'x'; c == 'x'")).toEqual(ok(1));
});

test("interpretTuff: an element assignment updates the element: 5 + 2 returns Ok(7)", () => {
  expect(interpretTuff("let mut a = [1, 2]; a[0] = 5; a[0] + a[1]")).toEqual(
    ok(7),
  );
});

test("interpretTuff: a block-branch if followed by | is an InvalidTerm error", () => {
  expectErrorKind(
    "{ let mut x = 0; if (true) { x = 1; } else { x = 2; } | 2 }",
    "InvalidTerm",
  );
});

test("interpretTuff: { if (true) { 1 } else { 2 } | 2 } returns Ok(3)", () => {
  expect(interpretTuff("{ if (true) { 1 } else { 2 } | 2 }")).toEqual(ok(3));
});

test("interpretTuff: if (false) 1 else 2 | 4 returns Ok(6)", () => {
  expect(interpretTuff("if (false) 1 else 2 | 4")).toEqual(ok(6));
});

test("interpretTuff: if (false) 1 else 2 << 1 returns Ok(4)", () => {
  expect(interpretTuff("if (false) 1 else 2 << 1")).toEqual(ok(4));
});

test('interpretTuff: "let x : U8 = 100U8; x" => 100', () => {
  expect(interpretTuff("let x : U8 = 100U8; x")).toEqual(ok(100));
});

test('interpretTuff: "let x : Bool =  true; x" => 1', () => {
  expect(interpretTuff("let x : Bool =  true; x")).toEqual(ok(1));
});

test("interpretTuff: let x : Bool = 1; x is a TypeMismatch error", () => {
  expectErrorKind("let x : Bool = 1; x", "TypeMismatch");
});

test("interpretTuff: a Bool annotation keeps its type on reassignment", () => {
  expectErrorKind("let mut x : Bool = true; x = 1; x", "TypeMismatch");
  expect(interpretTuff("let mut x : Bool = true; x = false; x")).toEqual(ok(0));
});

test('interpretTuff: "let pt = { x : 3, y : 4 }; pt.x + pt.y" => 7', () => {
  expect(interpretTuff("let pt = { x : 3, y : 4 }; pt.x + pt.y")).toEqual(
    ok(7),
  );
});

test("interpretTuff: let x : Bool = 1 == 1; x returns Ok(1)", () => {
  expect(interpretTuff("let x : Bool = 1 == 1; x")).toEqual(ok(1));
});

test("interpretTuff: let x : U8 = 100; x is a TypeMismatch error", () => {
  expectErrorKind("let x : U8 = 100; x", "TypeMismatch");
});

test("interpretTuff: let x : I8 = 1I8; x returns Ok(1)", () => {
  expect(interpretTuff("let x : I8 = 1I8; x")).toEqual(ok(1));
});

test("interpretTuff: let x : I8 = 1U8; x is a TypeMismatch error", () => {
  expectErrorKind("let x : I8 = 1U8; x", "TypeMismatch");
});

test("interpretTuff: let x : U8 = 1U8 == 1U8; x is a TypeMismatch error", () => {
  expectErrorKind("let x : U8 = 1U8 == 1U8; x", "TypeMismatch");
});

test("interpretTuff: let x : U8 = 300U8; x is an IntegerOutOfRange error", () => {
  expectErrorKind("let x : U8 = 300U8; x", "IntegerOutOfRange");
});

test("interpretTuff: let x : Foo = 1; x is an InvalidTerm error", () => {
  expectErrorKind("let x : Foo = 1; x", "InvalidTerm");
});

test('interpretTuff: "let mut x = 0; while (x < 4) { x += 1; } x" => 4', () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual(
    ok(4),
  );
});

test('interpretTuff: "let mut x = 0; while (x < 4) x += 1; x" => 4', () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) x += 1; x")).toEqual(
    ok(4),
  );
});

test('interpretTuff: "let mut x = 0; if (x < 4) x += 1; x" => 1', () => {
  expect(interpretTuff("let mut x = 0; if (x < 4) x += 1; x")).toEqual(ok(1));
});

test("interpretTuff: an if may mix a braced then branch with an unbraced else branch", () => {
  expect(
    interpretTuff("let mut x = 0; if (true) { x += 1; } else x += 2; x"),
  ).toEqual(ok(1));
  expect(
    interpretTuff("let mut x = 0; if (false) { x += 1; } else x += 2; x"),
  ).toEqual(ok(2));
});

test("interpretTuff: an if may be the unbraced branch of another if, and the else binds to the inner if", () => {
  expect(interpretTuff("let mut x = 0; if (true) if (true) x += 1; x")).toEqual(
    ok(1),
  );
  expect(
    interpretTuff("let mut x = 0; if (true) if (false) x += 1; else x += 2; x"),
  ).toEqual(ok(2));
});

test("interpretTuff: a let as an unbraced if body is an InvalidTerm error that names the rule", () => {
  const result = interpretTuff("let mut x = 0; if (x < 4) let y = 1; x");

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("InvalidTerm");
    expect(result.error.why).toContain("a statement other than let");
  }
});

test("interpretTuff: unbraced if branches choose one statement each", () => {
  expect(
    interpretTuff("let mut x = 5; if (x < 4) x += 1; else x += 2; x"),
  ).toEqual(ok(7));
});

test("interpretTuff: a U8 loop stops at its bound, and a compound assignment past the range is IntegerOutOfRange", () => {
  expect(
    interpretTuff("let mut x : U8 = 250U8; while (x < 255U8) { x += 1U8; } x"),
  ).toEqual(ok(255));
  expectErrorKind("let mut x : U8 = 0U8; x += 300U8; x", "IntegerOutOfRange");
});

test("interpretTuff: a let inside a braced loop body is scoped to each pass, and a missing ';' before '}' is an InvalidTerm error", () => {
  expect(
    interpretTuff("let mut x = 0; while (x < 3) { let y = 1; x += y; } x"),
  ).toEqual(ok(3));
  expectErrorKind("let mut x = 0; while (x < 2) { x += 1 } x", "InvalidTerm");
});

test("interpretTuff: an unbraced while body that is a let is an InvalidTerm error", () => {
  expectErrorKind("let mut x = 0; while (x < 2) let y = 1; x", "InvalidTerm");
});

test("interpretTuff: a while loop whose condition is false runs zero times", () => {
  expect(interpretTuff("let mut x = 0; while (false) { x += 1; } x")).toEqual(
    ok(0),
  );
});

test("interpretTuff: while (1) { } is a TypeMismatch error", () => {
  expectErrorKind("while (1) { } 0", "TypeMismatch");
});
