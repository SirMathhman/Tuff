import { expect, test } from "bun:test";
import { describeError, interpretTuff, interpretTuffModules, type TuffError } from "./index.ts";
import { ok } from "./errors.ts";
import { expectErrorKind, expectWhere } from "./test-support.ts";

test("interpretTuff('1') returns Ok(1)", () => {
  expect(interpretTuff("1")).toEqual(ok(1));
});

test("interpretTuff('1 + 2') returns Ok(3)", () => {
  expect(interpretTuff("1 + 2")).toEqual(ok(3));
});

test("interpretTuff('2 + 3 - 4') returns Ok(1)", () => {
  expect(interpretTuff("2 + 3 - 4")).toEqual(ok(1));
});
test("interpretTuff('-5') returns Ok(-5)", () => {
  expect(interpretTuff("-5")).toEqual(ok(-5));
});

test("interpretTuff('1 - -2') returns Ok(3)", () => {
  expect(interpretTuff("1 - -2")).toEqual(ok(3));
});

test("interpretTuff('1+') is an InvalidTerm error", () => {
  expectErrorKind("1+", "InvalidTerm");
});

test("interpretTuff('9007199254740993') is a TermTooLarge error", () => {
  expectErrorKind("9007199254740993", "TermTooLarge");
});

function expectErrorDetails(source: string): void {
  const result = interpretTuff(source);

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.why).not.toBe("");
    expect(result.error.where.index).toBeGreaterThanOrEqual(0);
    expect(result.error.fix).not.toBe("");
  }
}

test("every error has why, where, and fix", () => {
  ["1+", "9007199254740993", "abc"].forEach(expectErrorDetails);
});
test("interpretTuff('9007199254740991 + 2 - 2') is a ResultTooLarge error", () => {
  expectErrorKind("9007199254740991 + 2 - 2", "ResultTooLarge");
});

test("interpretTuff('9007199254740991 - 1') returns Ok(9007199254740990)", () => {
  expect(interpretTuff("9007199254740991 - 1")).toEqual(ok(9007199254740990));
});
test("interpretTuff('2\\t + 3') returns Ok(5)", () => {
  expect(interpretTuff("2\t + 3")).toEqual(ok(5));
});
test("interpretTuff('-(2 + 3)') returns Ok(-5)", () => {
  expect(interpretTuff("-(2 + 3)")).toEqual(ok(-5));
});
test("interpretTuff('(1 + 2}') is an error", () => {
  expect(interpretTuff("(1 + 2}").ok).toBe(false);
});

test("interpretTuff('()') is an error", () => {
  expect(interpretTuff("()").ok).toBe(false);
});

test("interpretTuff('(1 + 2') is an error", () => {
  expect(interpretTuff("(1 + 2").ok).toBe(false);
});
test("NestingTooDeep has why, where, and fix", () => {
  const source = "(".repeat(1001) + "1" + ")".repeat(1001);

  expectErrorDetails(source);
  const result = interpretTuff(source);

  expect(!result.ok && result.error.where.index).toBe(1000);
});

test("interpretTuff with a 100000-term chain returns Ok(100000)", () => {
  expect(interpretTuff(Array(100000).fill("1").join(" + "))).toEqual(
    ok(100000),
  );
});
test("interpretTuff('{1)') is an InvalidTerm error at the stray ')'", () => {
  expectWhere("{1)", "InvalidTerm", ")", 2);
});
test("interpretTuff('{ 1 } }') is an InvalidTerm error at the stray '}'", () => {
  expectWhere("{ 1 } }", "InvalidTerm", "}", 3);
});
test("interpretTuff('y') is an UndefinedName error", () => {
  expectErrorKind("y", "UndefinedName");
});
test("interpretTuff('1\\n+2') returns Ok(3)", () => {
  expect(interpretTuff("1\n+2")).toEqual(ok(3));
});
test("interpretTuff: 1 < 2 returns Ok(1)", () => {
  expect(interpretTuff("1 < 2")).toEqual(ok(1));
});

test("interpretTuff: 2 <= 1 returns Ok(0)", () => {
  expect(interpretTuff("2 <= 1")).toEqual(ok(0));
});

test("interpretTuff: 1 + 2 < 4 returns Ok(1)", () => {
  expect(interpretTuff("1 + 2 < 4")).toEqual(ok(1));
});

test("interpretTuff: 1 != 1 returns Ok(0)", () => {
  expect(interpretTuff("1 != 1")).toEqual(ok(0));
});
test("interpretTuff: a private-use character U+E000 is an InvalidTerm error", () => {
  expectErrorKind("1  2", "InvalidTerm");
});

test("interpretTuff: a private-use character U+E001 is an InvalidTerm error", () => {
  expectErrorKind("1  2", "InvalidTerm");
});

test("interpretTuff: a private-use character U+E002 is an InvalidTerm error", () => {
  expectErrorKind("1  2", "InvalidTerm");
});

test("interpretTuff: a private-use character U+E003 is an InvalidTerm error", () => {
  expectErrorKind("1  2", "InvalidTerm");
});

test("interpretTuff: 1 <= 2 returns a value", () => {
  expect(interpretTuff("1 <= 2").ok).toBe(true);
});

test("interpretTuff: 1 >= 2 returns a value", () => {
  expect(interpretTuff("1 >= 2").ok).toBe(true);
});

test("interpretTuff: 1 == 2 returns a value", () => {
  expect(interpretTuff("1 == 2").ok).toBe(true);
});

test("interpretTuff: 1 != 2 returns a value", () => {
  expect(interpretTuff("1 != 2").ok).toBe(true);
});

test("interpretTuff: 1 < 2 returns a value", () => {
  expect(interpretTuff("1 < 2").ok).toBe(true);
});

test("interpretTuff: 1 > 2 returns a value", () => {
  expect(interpretTuff("1 > 2").ok).toBe(true);
});

test("interpretTuff: 1 <= 2 <= 3 is an InvalidTerm error", () => {
  expectErrorKind("1 <= 2 <= 3", "InvalidTerm");
});
test("interpretTuff: true || false returns Ok(1)", () => {
  expect(interpretTuff("true || false")).toEqual(ok(1));
});

test("interpretTuff: !true returns Ok(0)", () => {
  expect(interpretTuff("!true")).toEqual(ok(0));
});
test("interpretTuff: !1 is a TypeMismatch error", () => {
  expectErrorKind("!1", "TypeMismatch");
});
test("interpretTuff: !1 is a TypeMismatch at the ! operator", () => {
  expectWhere("!1", "TypeMismatch", "!", 0);
});
test("interpretTuff: !!true nests and returns Ok(1)", () => {
  expect(interpretTuff("!!true")).toEqual(ok(1));
});
test("interpretTuff: 'a' returns its ASCII value 97", () => {
  expect(interpretTuff("'a'")).toEqual(ok(97));
});

test("interpretTuff: 'a' == 'a' returns Ok(1)", () => {
  expect(interpretTuff("'a' == 'a'")).toEqual(ok(1));
});

test("interpretTuff: 'a' < 'b' is a TypeMismatch error", () => {
  expectErrorKind("'a' < 'b'", "TypeMismatch");
});

test("interpretTuff: 'ab' is an InvalidTerm error", () => {
  expectErrorKind("'ab'", "InvalidTerm");
});

test("interpretTuff: an unknown escape '\\q' is an InvalidTerm error", () => {
  expectErrorKind("'\\q'", "InvalidTerm");
});

test("interpretTuff: an escaped quote with no closer reports the missing closing quote", () => {
  const result = interpretTuff("'\\");

  expect(!result.ok && result.error.kind).toBe("InvalidTerm");
  expect(!result.ok && result.error.why.includes("closing")).toBe(true);
});

test("interpretTuff: an unclosed string 'a reports the missing closing quote", () => {
  const result = interpretTuff("'a");

  expect(!result.ok && result.error.why.includes("closing")).toBe(true);
});
test("interpretTuff: 'a' + 1 is a TypeMismatch error", () => {
  expectErrorKind("'a' + 1", "TypeMismatch");
});

test("interpretTuff: an escaped backslash '\\\\' returns its code 92", () => {
  expect(interpretTuff("'\\\\'")).toEqual(ok(92));
});
test("interpretTuff: an element of the wrong type is a TypeMismatch error", () => {
  expectErrorKind("let mut a = [1]; a[0] = true;", "TypeMismatch");
});

test("interpretTuff: mixed element types are a TypeMismatch error", () => {
  expectErrorKind("[1, true]", "TypeMismatch");
});
test("interpretTuff: 7 / 2 truncates toward zero and returns Ok(3)", () => {
  expect(interpretTuff("7 / 2")).toEqual(ok(3));
});

test("interpretTuff: -7 / 2 truncates toward zero and returns Ok(-3)", () => {
  expect(interpretTuff("-7 / 2")).toEqual(ok(-3));
});

test("interpretTuff: 1 / 0 is a DivisionByZero error", () => {
  expectErrorKind("1 / 0", "DivisionByZero");
});
test("interpretTuff: 1 | 2 returns Ok(3)", () => {
  expect(interpretTuff("1 | 2")).toEqual(ok(3));
});
test("interpretTuff: 1 << 3 returns Ok(8)", () => {
  expect(interpretTuff("1 << 3")).toEqual(ok(8));
});

test("interpretTuff: 16 >> 2 returns Ok(4)", () => {
  expect(interpretTuff("16 >> 2")).toEqual(ok(4));
});

test("interpretTuff: a shift by 32 is a BitwiseOutOfRange error", () => {
  expectErrorKind("1 << 32", "BitwiseOutOfRange");
});

test("interpretTuff: an operand outside 32 bits is a BitwiseOutOfRange error", () => {
  expectErrorKind("3000000000 | 1", "BitwiseOutOfRange");
});
test("interpretTuff: -1 >> 31 returns Ok(-1) and -8 >> 1 returns Ok(-4)", () => {
  expect(interpretTuff("-1 >> 31")).toEqual(ok(-1));
  expect(interpretTuff("-8 >> 1")).toEqual(ok(-4));
});

test("interpretTuff: 1 << 31 returns Ok(-2147483648)", () => {
  expect(interpretTuff("1 << 31")).toEqual(ok(-2147483648));
});
test('interpretTuff: "100U64" => 100', () => {
  expect(interpretTuff("100U64")).toEqual(ok(100));
});

test("interpretTuff: 1U64 + 1 is a U64 with value 2, since a plain number takes the sized type", () => {
  expect(interpretTuff("1U64 + 1")).toEqual(ok(2));
});

test("interpretTuff: 0U64 - 1U64 is a U64OutOfRange error", () => {
  expectErrorKind("0U64 - 1U64", "U64OutOfRange");
});

test("interpretTuff: 18446744073709551616U64 is a U64OutOfRange error", () => {
  expectErrorKind("18446744073709551616U64", "U64OutOfRange");
});
test("interpretTuff: 2U64 / 0U64 is a DivisionByZero error that says U64, not number", () => {
  const result = interpretTuff("2U64 / 0U64");

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("DivisionByZero");
    expect(result.error.why).not.toContain("number");
  }
});

test("interpretTuff: 9007199254740993U64 is a ResultTooLarge error that describes the program result", () => {
  const result = interpretTuff("9007199254740993U64");

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("ResultTooLarge");
    expect(result.error.why).not.toContain("running value");
  }
});

test("interpretTuff: 9007199254740992U64 - 1U64 returns Ok(9007199254740991)", () => {
  expect(interpretTuff("9007199254740992U64 - 1U64")).toEqual(
    ok(9007199254740991),
  );
});

test("interpretTuff: 9007199254740991U64 + 1U64 is a ResultTooLarge error", () => {
  expectErrorKind("9007199254740991U64 + 1U64", "ResultTooLarge");
});

test("interpretTuff: 18446744073709551615U64 + 1U64 is a U64OutOfRange error", () => {
  expectErrorKind("18446744073709551615U64 + 1U64", "U64OutOfRange");
});

test("interpretTuff: 1U64 << 31U64 returns Ok(2147483648)", () => {
  expect(interpretTuff("1U64 << 31U64")).toEqual(ok(2147483648));
});

test("interpretTuff: 1U64 << 32U64 is a BitwiseOutOfRange error", () => {
  expectErrorKind("1U64 << 32U64", "BitwiseOutOfRange");
});

test("interpretTuff: -1U64 is a TypeMismatch error", () => {
  expectErrorKind("-1U64", "TypeMismatch");
});

test("interpretTuff: 1U64 == 1 is a TypeMismatch error", () => {
  expectErrorKind("1U64 == 1", "TypeMismatch");
});
test("interpretTuff: the maximum literal of each sized type returns its value", () => {
  const cases: [string, number][] = [
    ["255U8", 255],
    ["65535U16", 65535],
    ["4294967295U32", 4294967295],
    ["127I8", 127],
    ["32767I16", 32767],
    ["2147483647I32", 2147483647],
    ["9007199254740991I64", 9007199254740991],
  ];

  cases.forEach(([source, value]) => {
    expect(interpretTuff(source)).toEqual(ok(value));
  });
});

test("interpretTuff: one above the maximum of each sized type is an IntegerOutOfRange error", () => {
  [
    "256U8",
    "65536U16",
    "4294967296U32",
    "128I8",
    "32768I16",
    "2147483648I32",
  ].forEach((source) => {
    expectErrorKind(source, "IntegerOutOfRange");
  });
});

test("interpretTuff: 200U8 + 100U8 is an IntegerOutOfRange error", () => {
  expectErrorKind("200U8 + 100U8", "IntegerOutOfRange");
});

test("interpretTuff: -128I8 returns Ok(-128) and -(-128I8) is an IntegerOutOfRange error", () => {
  expect(interpretTuff("-128I8")).toEqual(ok(-128));
  expectErrorKind("-(-128I8)", "IntegerOutOfRange");
});

test("interpretTuff: -1U8 is a TypeMismatch error", () => {
  expectErrorKind("-1U8", "TypeMismatch");
});

test("interpretTuff: 1U8 + 1U16 is a TypeMismatch error", () => {
  expectErrorKind("1U8 + 1U16", "TypeMismatch");
});
test("interpretTuff: 0I8 - 1I8 returns Ok(-1)", () => {
  expect(interpretTuff("0I8 - 1I8")).toEqual(ok(-1));
});

test("interpretTuff: 9007199254740991I64 + 1I64 is a ResultTooLarge error", () => {
  expectErrorKind("9007199254740991I64 + 1I64", "ResultTooLarge");
});

test("interpretTuff: 4I8 >> -1I8 is a BitwiseOutOfRange error at >> that names -1", () => {
  const result = interpretTuff("4I8 >> -1I8");

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("BitwiseOutOfRange");
    expect(result.error.where.text).toBe(">>");
    expect(result.error.why).toContain("-1");
  }
});

test("interpretTuff: 1I8 << -1I8 is a BitwiseOutOfRange error", () => {
  expectErrorKind("1I8 << -1I8", "BitwiseOutOfRange");
});
test("interpretTuff: a lowercase bool is not a type name, and a bracketed value is not a Bool", () => {
  expectErrorKind("let x : bool = true; x", "InvalidTerm");
  expectErrorKind("let x : Bool = [true]; x", "TypeMismatch");
});
test("interpretTuff: x /= 0 is a DivisionByZero error", () => {
  expectErrorKind("let mut x = 5; x /= 0; x", "DivisionByZero");
});

test("interpretTuff: 4I8 >> 0I8 returns Ok(4)", () => {
  expect(interpretTuff("4I8 >> 0I8")).toEqual(ok(4));
});

test("interpretTuff: 1I32 << 32I32 is a BitwiseOutOfRange error", () => {
  expectErrorKind("1I32 << 32I32", "BitwiseOutOfRange");
});

test("interpretTuff: 1 == true is a TypeMismatch error", () => {
  expectErrorKind("1 == true", "TypeMismatch");
});

test("interpretTuff: 1 < 2 < 3 is an InvalidTerm error", () => {
  expectErrorKind("1 < 2 < 3", "InvalidTerm");
});

test("interpretTuff('true') returns Ok(1)", () => {
  expect(interpretTuff("true")).toEqual(ok(1));
});

test("interpretTuff('true + 1') is a TypeMismatch error", () => {
  expectErrorKind("true + 1", "TypeMismatch");
});

test("interpretTuff('') is an error, not 0", () => {
  expect(interpretTuff("").ok).toBe(false);
});

test("interpretTuff('   ') is an error, not 0", () => {
  expect(interpretTuff("   ").ok).toBe(false);
});

test("interpretTuff('abc') is an error, not NaN", () => {
  expect(interpretTuff("abc").ok).toBe(false);
});

test("interpretTuff('0x1F') is an error", () => {
  expect(interpretTuff("0x1F").ok).toBe(false);
});
test("interpretTuff: a plain number argument for an I32 parameter gives it the I32 type, returning Ok(7)", () => {
  expect(interpretTuff("fn add(first : I32, second : I32) : I32 => first + second; add(3, 4)")).toEqual(ok(7));
});

test("interpretTuff: 1 is I32 returns Ok(1), since a plain number is I32", () => {
  expect(interpretTuff("1 is I32")).toEqual(ok(1));
});

test("interpretTuff: let x : I32 = 1; x returns Ok(1)", () => {
  expect(interpretTuff("let x : I32 = 1; x")).toEqual(ok(1));
});
test("interpretTuff: two parameters with one name are an InvalidTerm error", () => {
  expectErrorKind(
    "fn f(first : I32, first : I32) : I32 => first; f(1I32, 2I32)",
    "InvalidTerm",
  );
});
test("interpretTuff: a body result past the parameter's type range is an IntegerOutOfRange error", () => {
  expectErrorKind(
    "fn f(first : U8) : U8 => first + 1U8; f(255U8)",
    "IntegerOutOfRange",
  );
});

test("interpretTuff: 2U8 is U8 returns Ok(1)", () => {
  expect(interpretTuff("2U8 is U8")).toEqual(ok(1));
});

test("interpretTuff: 2 is U8 returns Ok(0), since a plain number is not a sized integer", () => {
  expect(interpretTuff("2 is U8")).toEqual(ok(0));
});

test("interpretTuff: a Void value cannot be tested with is, a TypeMismatch error", () => {
  expectErrorKind("fn f() : Void => {} f() is I32", "TypeMismatch");
});

test("interpretTuff: testing against an undeclared struct name is an InvalidTerm error", () => {
  expectErrorKind("2 is Q", "InvalidTerm");
});

test("interpretTuff: a type test does not move an array name, so a[0] after it returns Ok(1)", () => {
  expect(interpretTuff("let a : [I32; 2] = [1I32, 2I32]; let b : Bool = a is [I32; 2]; a[0]")).toEqual(ok(1));
});

test("interpretTuff: a type test does not move a struct name, so p.x after it returns Ok(1)", () => {
  expect(interpretTuff("struct P { x : I32 } let p : P = P { x : 1I32 }; let b = p is P; p.x")).toEqual(ok(1));
});

test("interpretTuff: an array name survives two type tests in one expression, returning Ok(1)", () => {
  expect(interpretTuff("let a : [I32; 2] = [1I32, 2I32]; a is [I32; 2] && a is [I32; 2]")).toEqual(ok(1));
});

test("the static check reports no UseAfterMove for a type test followed by an array read", () => {
  expect(interpretTuff("let a : [I32; 2] = [1I32, 2I32]; let b : Bool = a is [I32; 2]; a[0]")).not.toEqual(expect.objectContaining({ ok: false, error: expect.objectContaining({ kind: "UseAfterMove" }) }));
});

test("interpretTuff: (1 + 1U8) is U8 returns Ok(1)", () => {
  expect(interpretTuff("(1 + 1U8) is U8")).toEqual(ok(1));
});

test("interpretTuff: 300 + 1U8 is an IntegerOutOfRange error, since 300 is outside U8", () => {
  expectErrorKind("300 + 1U8", "IntegerOutOfRange");
});

test("interpretTuff: -1 + 1U8 is an IntegerOutOfRange error, since the plain number is below U8", () => {
  expectErrorKind("-1 + 1U8", "IntegerOutOfRange");
});

test("interpretTuff: 1 + 1U8 + 1U16 is a TypeMismatch error, since a second sized type does not mix", () => {
  expectErrorKind("1 + 1U8 + 1U16", "TypeMismatch");
});

test("interpretTuff: 1 == 1U8 is a TypeMismatch error, since comparisons never promote", () => {
  expectErrorKind("1 == 1U8", "TypeMismatch");
});

test("interpretTuff: let x : U16 = 1 + 1U8; x is a TypeMismatch error, since the sum is a U8", () => {
  expectErrorKind("let x : U16 = 1 + 1U8; x", "TypeMismatch");
});

test("interpretTuff: 1 << 2U8 returns Ok(4), with a sized shift amount and a plain left operand", () => {
  expect(interpretTuff("1 << 2U8")).toEqual(ok(4));
});

test("interpretTuff: 1 | 1U8 returns Ok(1), with bitwise promotion", () => {
  expect(interpretTuff("1 | 1U8")).toEqual(ok(1));
});

test("interpretTuff: if (false) 300 + 1U8 else 0 returns Ok(0), since the static check reports no value-range error", () => {
  expect(interpretTuff("if (false) 300 + 1U8 else 0")).toEqual(ok(0));
});

test("interpretTuff: a plain number written into a U8 place of unknown type is a TypeMismatch error", () => {
  expectErrorKind("fn f() => 1U8; let mut x = f(); x = 5; x", "TypeMismatch");
});

test("interpretTuff: a plain number written into an array element of unknown U8 type is a TypeMismatch error", () => {
  expectErrorKind("fn f() => 1U8; let mut a = [f()]; a[0] = 5; a[0]", "TypeMismatch");
});

test("interpretTuff: a plain number past U8's range written into a U8 place of unknown type is a TypeMismatch error", () => {
  expectErrorKind("fn f() => 1U8; let mut x = f(); x = 300; x", "TypeMismatch");
});

test("interpretTuff: a plain number written into an I32 place of unknown type gives it the I32 type, returning Ok(5)", () => {
  expect(interpretTuff("fn f() => 1I32; let mut x = f(); x = 5; x")).toEqual(ok(5));
});

test("interpretTuff: 3000000000 written into an I32 place is an IntegerOutOfRange error", () => {
  expectErrorKind("fn f() => 1I32; let mut x = f(); x = 3000000000; x", "IntegerOutOfRange");
});

test("interpretTuff: a plain number written into an I32 array element returns Ok(5)", () => {
  expect(interpretTuff("let mut a = [1I32]; a[0] = 5; a[0]")).toEqual(ok(5));
});

test("interpretTuff: 3000000000 is I32 returns Ok(0), since is reports an out-of-range plain number as not matching", () => {
  expect(interpretTuff("3000000000 is I32")).toEqual(ok(0));
});

test("interpretTuff: fn Wrapper() => { this } Wrapper() is Wrapper returns Ok(1), since a function may return a record and a function name tests against its result type", () => {
  expect(interpretTuff("fn Wrapper() => { this } Wrapper() is Wrapper")).toEqual(ok(1));
});

test("interpretTuff: 1 is F returns Ok(1) when F's declared result type is I32", () => {
  expect(interpretTuff("fn F() => 1I32; 1 is F")).toEqual(ok(1));
});

test("interpretTuff: 1 is F, where F returns an inferred plain number, is true", () => {
  expect(interpretTuff("fn F() => 1; 1 is F")).toEqual(ok(1));
});

test("interpretTuff: 3000000000 is F, where F returns I32, is false rather than an error", () => {
  expect(interpretTuff("fn F() : I32 => 1; 3000000000 is F")).toEqual(ok(0));
});

test("interpretTuff: 1U8 is F, where F returns I32, is false", () => {
  expect(interpretTuff("fn F() : I32 => 1; 1U8 is F")).toEqual(ok(0));
});

test("interpretTuff: V() is V, where V returns Void, is a TypeMismatch error", () => {
  expectErrorKind("fn V() : Void => {} V() is V", "TypeMismatch");
});

test("interpretTuff: H() is H, where H returns a function, is a TypeMismatch error", () => {
  expectErrorKind("fn G() : I32 => 1; fn H() => &G; H() is H", "TypeMismatch");
});

test("interpretTuff: a type test names only functions declared before it, so a later name is an InvalidTerm error", () => {
  expectErrorKind("fn F() : Bool => 1 is G; fn G() : I32 => 1; 0", "InvalidTerm");
});

test("interpretTuff: fn Wrapper() => { let x = 1; this } Wrapper().x is I32 returns Ok(1), since the field is a plain number, which is I32", () => {
  expect(interpretTuff("fn Wrapper() => { let x = 1; this } Wrapper().x is I32")).toEqual(ok(1));
});

test("interpretTuffModules('main', { main: '1' }) returns Ok(1)", () => {
  expect(interpretTuffModules("main", { main: "1" })).toEqual(ok(1));
});

test("interpretTuffModules('app', { main: '1' }) is an UndefinedModule error", () => {
  const result = interpretTuffModules("app", { main: "1" });

  expect(!result.ok && result.error.kind).toBe("UndefinedModule");
  expect(!result.ok && result.error.where.text).toBe("app");
});

test("interpretTuffModules('toString', { main: '1' }) is an UndefinedModule error", () => {
  const result = interpretTuffModules("toString", { main: "1" });

  expect(!result.ok && result.error.kind).toBe("UndefinedModule");
});

test("interpretTuffModules('__proto__', {}) is an UndefinedModule error", () => {
  const result = interpretTuffModules("__proto__", {});

  expect(!result.ok && result.error.kind).toBe("UndefinedModule");
});

test("describeError of interpretTuffModules('app', { main: '1' }) names the module, not index 0", () => {
  const result = interpretTuffModules("app", { main: "1" });

  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(describeError(result.error)).not.toContain("index 0");
  }
});
