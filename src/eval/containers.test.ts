import { expect, test } from "bun:test";
import { interpretTuff } from "../index.ts";
import { ok } from "../errors.ts";
import { expectErrorKind, expectWhere } from "../test-support.ts";

test("interpretTuff('2 * 3 + 4') returns Ok(10)", () => {
  expect(interpretTuff("2 * 3 + 4")).toEqual(ok(10));
});

test("interpretTuff('99999999999 * 99999999999') is a ResultTooLarge error", () => {
  expectErrorKind("99999999999 * 99999999999", "ResultTooLarge");
});

test("interpretTuff('2 * -3') returns Ok(-6)", () => {
  expect(interpretTuff("2 * -3")).toEqual(ok(-6));
});

test("interpretTuff('- 2 * 3') returns Ok(-6)", () => {
  expect(interpretTuff("- 2 * 3")).toEqual(ok(-6));
});

test("interpretTuff('1 * 2 * 3 - 4 * 5') returns Ok(-14)", () => {
  expect(interpretTuff("1 * 2 * 3 - 4 * 5")).toEqual(ok(-14));
});

test("interpretTuff('(2 + 3) * 4') returns Ok(20)", () => {
  expect(interpretTuff("(2 + 3) * 4")).toEqual(ok(20));
});

test("interpretTuff('((1 + 2) * 3)') returns Ok(9)", () => {
  expect(interpretTuff("((1 + 2) * 3)")).toEqual(ok(9));
});

test("interpretTuff('{ 2 + 3 } * 4') returns Ok(20)", () => {
  expect(interpretTuff("{ 2 + 3 } * 4")).toEqual(ok(20));
});

test("interpretTuff('({ 2 + 3 } * 4)') returns Ok(20)", () => {
  expect(interpretTuff("({ 2 + 3 } * 4)")).toEqual(ok(20));
});

test("interpretTuff with 50000 nested parentheses returns NestingTooDeep", () => {
  expectErrorKind(
    "(".repeat(50000) + "1" + ")".repeat(50000),
    "NestingTooDeep",
  );
});

test("interpretTuff with 1000 nested parentheses returns Ok(1)", () => {
  expect(interpretTuff("(".repeat(1000) + "1" + ")".repeat(1000))).toEqual(
    ok(1),
  );
});

test("interpretTuff('(1 + 2}') reports the '}' at index 4", () => {
  expectWhere("(1 + 2}", "InvalidTerm", "}", 4);
});

test("interpretTuff with 1001 nested braces returns NestingTooDeep at index 1000", () => {
  expectWhere(
    "{".repeat(1001) + "1" + "}".repeat(1001),
    "NestingTooDeep",
    "{",
    1000,
  );
});

test("interpretTuff with 1000 nested braces returns Ok(1)", () => {
  expect(interpretTuff("{".repeat(1000) + "1" + "}".repeat(1000))).toEqual(
    ok(1),
  );
});

test("interpretTuff with 50000 nested braces returns NestingTooDeep", () => {
  expectErrorKind(
    "{".repeat(50000) + "1" + "}".repeat(50000),
    "NestingTooDeep",
  );
});

test("interpretTuff('{ let x = 2 + 3; x } * 4') returns Ok(20)", () => {
  expect(interpretTuff("{ let x = 2 + 3; x } * 4")).toEqual(ok(20));
});

test("interpretTuff('let x = 2; x * 3') returns Ok(6)", () => {
  expect(interpretTuff("let x = 2; x * 3")).toEqual(ok(6));
});

test("interpretTuff assignment inside a nested block persists after the block", () => {
  expect(interpretTuff("let mut x = 0; let y = { x = 5; x }; x + y")).toEqual(
    ok(10),
  );
});

test("interpretTuff with 1001 nested statement blocks returns NestingTooDeep", () => {
  expectErrorKind(
    "let mut x = 0; " + "{ x = 1; ".repeat(1001) + "}".repeat(1001) + " x",
    "NestingTooDeep",
  );
});

test("interpretTuff with 1001 nested if branches returns NestingTooDeep", () => {
  expectErrorKind(
    "if (true) ".repeat(1001) + "1 " + " else 2".repeat(1001),
    "NestingTooDeep",
  );
});

test("interpretTuff: true && false returns Ok(0)", () => {
  expect(interpretTuff("true && false")).toEqual(ok(0));
});

test("interpretTuff: 1 < 2 && 3 < 4 returns Ok(1)", () => {
  expect(interpretTuff("1 < 2 && 3 < 4")).toEqual(ok(1));
});

test("interpretTuff: false && 1 is a TypeMismatch error, since the right side is checked", () => {
  expectErrorKind("false && 1", "TypeMismatch");
});

test("interpretTuff: false && undefinedName is an UndefinedName error, since the right side is checked", () => {
  expectErrorKind("false && undefinedName", "UndefinedName");
});

test("interpretTuff: 1 && true is a TypeMismatch at the && operator", () => {
  expectWhere("1 && true", "TypeMismatch", "&&", 1);
});

test("interpretTuff: 1 == 1 && 2 < 3 returns Ok(1)", () => {
  expect(interpretTuff("1 == 1 && 2 < 3")).toEqual(ok(1));
});

test("interpretTuff: the else branch stops before && and is a TypeMismatch", () => {
  expectErrorKind("if (true) 1 else 2 && true", "TypeMismatch");
});

test("interpretTuff: 5000 nested ! returns NestingTooDeep", () => {
  expectErrorKind("!".repeat(5000) + "true", "NestingTooDeep");
});

test("interpretTuff: 1001 nested else-if returns NestingTooDeep", () => {
  expectErrorKind("if (false) 1 else ".repeat(1001) + "2", "NestingTooDeep");
});

test("interpretTuff: let array = [1, 2, 3]; array[0] + array[1] + array[2] returns Ok(6)", () => {
  expect(
    interpretTuff("let array = [1, 2, 3]; array[0] + array[1] + array[2]"),
  ).toEqual(ok(6));
});

test("interpretTuff: an index past the end is an IndexOutOfRange error", () => {
  expectErrorKind("let mut a = [1, 2]; a[5]", "IndexOutOfRange");
});

test("interpretTuff: a negative index is an IndexOutOfRange error", () => {
  expectErrorKind("let mut a = [1, 2]; a[-1]", "IndexOutOfRange");
});

test("interpretTuff: a whole array used after a move is a UseAfterMove error", () => {
  expectErrorKind("let a = [1]; let b = a; a[0]", "UseAfterMove");
});

test("interpretTuff: nested indexing grid[1][0] returns Ok(3)", () => {
  expect(interpretTuff("let grid = [[1, 2], [3, 4]]; grid[1][0]")).toEqual(
    ok(3),
  );
});

test("interpretTuff: reassigning a number array to a string array is a TypeMismatch error", () => {
  expectErrorKind("let mut a = [1]; a = ['x']; 0", "TypeMismatch");
});

test("interpretTuff: a nested array of mixed element types is a TypeMismatch error", () => {
  expectErrorKind("let g = [[1], ['a']]; 0", "TypeMismatch");
});

test("interpretTuff: replacing a nested array with another of the same type returns Ok(2)", () => {
  expect(interpretTuff("let mut g = [[1]]; g[0] = [2]; g[0][0]")).toEqual(
    ok(2),
  );
});

test("interpretTuff: an empty array literal is an EmptyArrayLiteral error", () => {
  expectErrorKind("[]", "EmptyArrayLiteral");
});

test("interpretTuff: using a whole array after it was moved is a UseAfterMove error", () => {
  expectErrorKind("let a = [1]; let b = a; a[0]", "UseAfterMove");
});

test("interpretTuff: indexing an array does not move it: Ok(1)", () => {
  expect(interpretTuff("let a = [1]; let b = a[0]; a[0]")).toEqual(ok(1));
});

test("interpretTuff: let x = 1; let y = &x; *y returns Ok(1)", () => {
  expect(interpretTuff("let x = 1; let y = &x; *y")).toEqual(ok(1));
});

test("interpretTuff: writing through &mut changes the borrowed name: Ok(2)", () => {
  expect(interpretTuff("let mut x = 1; let y = &mut x; *y = 2; x")).toEqual(
    ok(2),
  );
});

test("interpretTuff: writing through a read-only reference is an ImmutableAssignment error", () => {
  expectErrorKind("let x = 1; let y = &x; *y = 2; x", "ImmutableAssignment");
});

test("interpretTuff: a program that is a reference is a TypeMismatch error", () => {
  expectErrorKind("let x = 1; &x", "TypeMismatch");
});

test("interpretTuff: a reference that outlives its block is a ReferenceEscapes error", () => {
  expectErrorKind("let y = { let x = 1; &x }; 0", "ReferenceEscapes");
});

test("interpretTuff: an outer reference reassigned to an inner name is a ReferenceEscapes error", () => {
  expectErrorKind(
    "let mut x = 1; let mut h = &x; let u = { let y = 2; h = &y; 0 }; *h",
    "ReferenceEscapes",
  );
});

test("interpretTuff: an array holding an inner reference is a ReferenceEscapes error", () => {
  expectErrorKind(
    "let mut x = 1; let mut a = [&x]; let u = { let y = 2; a = [&y]; 0 }; *a[0]",
    "ReferenceEscapes",
  );
});

test("interpretTuff: a block-local reference stored in a block-local holder stays valid: Ok(1)", () => {
  expect(
    interpretTuff(
      "let mut x = 1; let mut h = &x; let u = { let mut y = 2; let k = &mut y; h = &x; 0 }; *h",
    ),
  ).toEqual(ok(1));
});

test("interpretTuff: 8 / 2 * 2 evaluates left to right and returns Ok(8)", () => {
  expect(interpretTuff("8 / 2 * 2")).toEqual(ok(8));
});

test("interpretTuff: 3 & 5 returns Ok(1)", () => {
  expect(interpretTuff("3 & 5")).toEqual(ok(1));
});

test("interpretTuff: -1 & 0 returns positive zero", () => {
  const result = interpretTuff("-1 & 0");

  expect(result.ok).toBe(true);
  expect(Object.is(result.ok ? result.value : undefined, 0)).toBe(true);
});

test("interpretTuff: 18446744073709551615U64 & 1U64 returns Ok(1)", () => {
  expect(interpretTuff("18446744073709551615U64 & 1U64")).toEqual(ok(1));
});

test("interpretTuff: 1U64 & 3U64 | 4U64 returns Ok(5)", () => {
  expect(interpretTuff("1U64 & 3U64 | 4U64")).toEqual(ok(5));
});

test("interpretTuff: -1I8 & 3I8 returns Ok(3) and 1I8 << 7I8 is an IntegerOutOfRange error", () => {
  expect(interpretTuff("-1I8 & 3I8")).toEqual(ok(3));
  expectErrorKind("1I8 << 7I8", "IntegerOutOfRange");
});

test('interpretTuff: "let x : [Bool; 3]=  [true, true, true]; x[0] && x[1] && x[2]" => 1', () => {
  expect(
    interpretTuff(
      "let x : [Bool; 3]=  [true, true, true]; x[0] && x[1] && x[2]",
    ),
  ).toEqual(ok(1));
});

test("interpretTuff: an array whose length differs from its annotation is a TypeMismatch error", () => {
  expectErrorKind("let x : [Bool; 2] = [true, true, true]; x", "TypeMismatch");
});

test("interpretTuff: an annotated array keeps its length on reassignment", () => {
  expectErrorKind(
    "let mut x : [Bool; 3] = [true, true, true]; x = [false]; x[0]",
    "TypeMismatch",
  );
  expect(
    interpretTuff(
      "let mut x : [Bool; 3] = [true, true, true]; x = [false, true, false]; x[2]",
    ),
  ).toEqual(ok(0));
});

test("interpretTuff: an element write must keep the element type of an annotated array", () => {
  expect(
    interpretTuff("let mut x : [U8; 2] = [1U8, 2U8]; x[0] = 9U8; x[0]"),
  ).toEqual(ok(9));
  expectErrorKind(
    "let mut x : [U8; 2] = [1U8, 2U8]; x[0] = 1; x[0]",
    "TypeMismatch",
  );
});

test("interpretTuff: an anonymous record field cannot be assigned, and a nested field can be read", () => {
  expectErrorKind(
    "let mut pt = { x : 3, y : 4 }; pt.x = 10; pt.x + pt.y",
    "ImmutableAssignment",
  );
  expect(interpretTuff("let pt = { a : { b : 5 } }; pt.a.b")).toEqual(ok(5));
});

test("interpretTuff: reading a field the record does not have is an UndefinedField error", () => {
  expectErrorKind("let pt = { x : 3 }; pt.z", "UndefinedField");
});

test("interpretTuff: comparing two records is a TypeMismatch that names the record", () => {
  const result = interpretTuff("let a = { x : 1 }; let b = { x : 1 }; a == b");

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("TypeMismatch");
    expect(result.error.why).toContain("a record");
  }
});

test("interpretTuff: assigning a field the record does not have is an UndefinedField error", () => {
  expectErrorKind("let mut p = { x : 1 }; p.z = 2; p.x", "UndefinedField");
});

test("interpretTuff: nested while loops run to completion", () => {
  expect(
    interpretTuff("let mut x = 0; while (x < 2) while (x < 2) x += 1; x"),
  ).toEqual(ok(2));
  expect(
    interpretTuff(
      "let mut x = 0; while (x < 3) { while (x < 2) { x += 1; } x += 1; } x",
    ),
  ).toEqual(ok(3));
});

test("interpretTuff: let x = 1; this.x returns Ok(1)", () => {
  expect(interpretTuff("let x = 1; this.x")).toEqual(ok(1));
});

test("interpretTuff: this.x reads the innermost binding of x", () => {
  expect(interpretTuff("let x = 1; let x = 2; this.x")).toEqual(ok(2));
});

test("interpretTuff: this.y for an unbound y is an UndefinedField error", () => {
  expectErrorKind("let x = 1; this.y", "UndefinedField");
});

test("interpretTuff: this is reserved, so let this = 1 is an InvalidTerm error", () => {
  expectErrorKind("let this = 1; 1", "InvalidTerm");
});

test("interpretTuff: this after a binding was moved is a UseAfterMove error", () => {
  expectErrorKind("let a = [1]; let b = a; this", "UseAfterMove");
});

test("interpretTuff: this as a program result is a TypeMismatch error naming a record", () => {
  expectErrorKind("let x = 5; this", "TypeMismatch");
});

test("interpretTuff: a reference to a binding that ends with its block cannot escape through this", () => {
  expectErrorKind("let k = { let y = 5; let r = &y; this }; k.r", "ReferenceEscapes");
});

test("interpretTuff: this.x + 1 returns Ok(2)", () => {
  expect(interpretTuff("let x = 1; this.x + 1")).toEqual(ok(2));
});

test("interpretTuff: let mut x = 0; this.x = 1; x returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 0; this.x = 1; x")).toEqual(ok(1));
});

test("interpretTuff: this.x = 1; on a Bool binding is a TypeMismatch error", () => {
  expectErrorKind("let mut x : Bool = true; this.x = 1; x", "TypeMismatch");
});

test("interpretTuff: let mut x = 0; if (true) this.x = 2; x returns Ok(2)", () => {
  expect(interpretTuff("let mut x = 0; if (true) this.x = 2; x")).toEqual(ok(2));
});

test("interpretTuff: let mut x = 0; this.x = this.x + 1; x returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 0; this.x = this.x + 1; x")).toEqual(ok(1));
});

test("interpretTuff: let mut x = 0; this.x.y = 1; x is an InvalidTerm error", () => {
  expectErrorKind("let mut x = 0; this.x.y = 1; x", "InvalidTerm");
});

test("interpretTuff: let mut x = 0; this.x += 1; x returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 0; this.x += 1; x")).toEqual(ok(1));
});
