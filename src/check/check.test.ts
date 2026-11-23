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

test("interpretTuff: a function body whose value differs from its return type is reported even when the function is never called", () => {
  expectErrorKind("fn f() : Bool => 1I32; 1", "TypeMismatch");
});

test("interpretTuff: a program that only runs checked code still returns Ok", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 1; } x")).toEqual(ok(1));
});
