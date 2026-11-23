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

test("interpretTuff: fn W() => { let x = 1; this } W().x is U8 is a TypeMismatch error, since a function with an omitted return type may not return a record", () => {
  expectErrorKind("fn W() => { let x = 1; this } W().x is U8", "TypeMismatch");
});

test("interpretTuff: fn W() => { let x = 1; this } W().y is a TypeMismatch error, since a function with an omitted return type may not return a record", () => {
  expectErrorKind("fn W() => { let x = 1; this } W().y", "TypeMismatch");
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
