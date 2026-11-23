import { expect, test } from "bun:test";
import { interpretTuff } from "../index.ts";
import { expectErrorKind } from "../test-support.ts";
import { ok } from "../errors.ts";

test("interpretTuff: if (false) { let x = 0; x = 1; } is an ImmutableAssignment error, because the untaken branch is checked", () => {
  expectErrorKind("if (false) { let x = 0; x = 1; }", "ImmutableAssignment");
});

test("interpretTuff: a TypeMismatch inside an untaken branch is reported", () => {
  expectErrorKind("if (false) { let mut x = 0; x = true; }", "TypeMismatch");
});

test("interpretTuff: an undefined name inside an untaken while body is reported", () => {
  expectErrorKind("let x = 1; while (false) { y = 2; } x", "UndefinedName");
});

test("interpretTuff: fn W() : I32 => { let x = 1; this } 0 is a TypeMismatch error, since a declared scalar result rejects a record", () => {
  expectErrorKind("fn W() : I32 => { let x = 1; this } 0", "TypeMismatch");
});

test("interpretTuff: fn W() => { let x = 1; this } W().x is U8 returns Ok(0), since the field is a plain number, which is not U8", () => {
  expect(interpretTuff("fn W() => { let x = 1; this } W().x is U8")).toEqual(ok(0));
});

test("interpretTuff: fn W() => { let x = 1; this } W().y is an UndefinedField error, since the record has no field y", () => {
  expectErrorKind("fn W() => { let x = 1; this } W().y", "UndefinedField");
});

test("interpretTuff: a function body whose value differs from its return type is reported even when the function is never called", () => {
  expectErrorKind("fn f() : Bool => 1I32; 1", "TypeMismatch");
});

test("interpretTuff: a program that only runs checked code still returns Ok", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 1; } x")).toEqual(ok(1));
});

test("interpretTuff: a call with the wrong argument count inside an untaken branch is a TypeMismatch error", () => {
  expectErrorKind("fn f(a : I32) : I32 => a; if (false) { let y = f(1I32, 2I32); } 1", "TypeMismatch");
});

test("interpretTuff: a Void function whose body is a number is a TypeMismatch error even when it is never called", () => {
  expectErrorKind("fn f() : Void => 0; 1", "TypeMismatch");
});

test("interpretTuff: a call to a function with an omitted return type never fails statically: if (false) { f(1I32) } else 2 returns Ok(2)", () => {
  expect(interpretTuff("fn f(x : I32) => x; if (false) { f(1I32) } else 2")).toEqual(ok(2));
});

test("interpretTuff: after a plain-number binding takes an I32 value, comparing it with a plain number is a TypeMismatch", () => {
  expectErrorKind("let mut x = 1; x = 5I32; x < 3", "TypeMismatch");
});

test("interpretTuff: after a plain-number binding takes an I32 value, comparing it with an I32 value returns Ok(1)", () => {
  expect(interpretTuff("let mut x = 1; x = 5I32; x == 5I32")).toEqual(ok(1));
});

test("interpretTuff: an untaken branch that assigns an I32 value leaves a later plain-number assignment valid, returning Ok(7)", () => {
  expect(interpretTuff("let mut x = 1; if (false) { x = 5I32; } x = 7; x")).toEqual(ok(7));
});

test("interpretTuff: reading a field of a struct after its binding was moved is a UseAfterMove error", () => {
  expectErrorKind("struct P { mut x : I32 } let mut p : P = P { x : 1I32 }; let q = p; p.x = 2I32; p", "UseAfterMove");
});

test("interpretTuff: an if expression that may assign an I32 value to a plain-number binding leaves it valid to compare with a plain number, returning Ok(1)", () => {
  expect(interpretTuff("let mut v = 1; let w = if (false) { v = 2I32; 1 } else { 2 }; v == 1")).toEqual(ok(1));
});

test("interpretTuff: an untaken if statement that assigns an I32 value leaves the binding valid to compare with a plain number, returning Ok(1)", () => {
  expect(interpretTuff("let mut v = 1; if (false) { v = 2I32; } v == 1")).toEqual(ok(1));
});

test("interpretTuff: a while loop that assigns an I32 value to a plain-number binding it reads is a TypeMismatch at run time", () => {
  expectErrorKind("let mut v = 0; while (v == 0) { v = 1I32; } v", "TypeMismatch");
});

test("interpretTuff: a function that assigns an I32 value to an outer plain-number binding, called later, returns Ok(2)", () => {
  expect(interpretTuff("let mut v = 1; fn set() : Void => { v = 2I32; } set(); v")).toEqual(ok(2));
});

test("interpretTuff: a block expression that may assign an I32 value to a plain-number binding leaves it valid to compare with a plain number, returning Ok(1)", () => {
  expect(interpretTuff("let mut v = 1; let w = { if (false) { v = 2I32; } 1 }; v == 1")).toEqual(ok(1));
});
