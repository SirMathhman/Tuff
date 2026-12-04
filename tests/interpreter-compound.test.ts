import { expect, test } from "bun:test";
import { interpretTuff } from "../index";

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