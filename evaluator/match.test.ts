import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff gives the value of the first case whose pattern matches", () => {
  expect(interpretTuff("let x = match (true) { case true => 1; case _ => 2; }; x")).toEqual({ ok: true, value: 1 });
});

test("interpretTuff accepts a boolean match with both cases and no _", () => {
  expect(interpretTuff("let x = match (false) { case true => 1; case false => 2; }; x")).toEqual({ ok: true, value: 2 });
});

test("interpretTuff rejects a match that does not cover every value", () => {
  expect(interpretTuff("let x = match (3) { case 3 => 7; }; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 33,
      message: "The match does not cover every value.",
      context: "the match whose closing brace is at position 33",
      why: "A match needs a _ case, or cases for both true and false when it matches a boolean, so every value has a case.",
      fix: "Add a case with _ => ... to the match.",
    },
  });
});

test("interpretTuff rejects a case that follows _", () => {
  expect(interpretTuff("let x = match (true) { case _ => 1; case true => 2; }; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 41,
      message: "This case can never match, because an earlier case already matches its value.",
      context: "the case at position 41",
      why: "A case after _ is unreachable, and so is a case that repeats a literal an earlier case already matched.",
      fix: "Remove this case, or change its pattern.",
    },
  });
});

test("interpretTuff matches a number value against number patterns", () => {
  expect(interpretTuff("let x = match (3) { case 3 => 7; case _ => 0; }; x")).toEqual({ ok: true, value: 7 });
});

test("interpretTuff rejects a pattern whose type differs from the value", () => {
  expect(interpretTuff("let x = match (3) { case true => 1; case _ => 2; }; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 25,
      message: "A case pattern is a boolean, but the value to match is a number.",
      context: "the pattern at position 25",
      why: "A case can match only a value of its own type, so the comparison could never succeed.",
      fix: "Write a number pattern, or match a boolean value.",
    },
  });
});

test("interpretTuff rejects case bodies of different types", () => {
  expect(interpretTuff("let x = match (true) { case true => 1; case _ => false; }; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 44,
      message: 'The cases of "match" have different types: a number and a boolean.',
      context: "the case at position 44",
      why: "The value of a match is the value of the case that runs, so every case must give the same type.",
      fix: "Make this case produce a number, or make every case produce a boolean.",
    },
  });
});

test("interpretTuff rejects a case that repeats an earlier literal", () => {
  expect(interpretTuff("let x = match (3) { case 3 => 1; case 3 => 2; case _ => 0; }; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 38,
      message: "This case can never match, because an earlier case already matches its value.",
      context: "the case at position 38",
      why: "A case after _ is unreachable, and so is a case that repeats a literal an earlier case already matched.",
      fix: "Remove this case, or change its pattern.",
    },
  });
});

test("interpretTuff rejects a match with no cases", () => {
  expect(interpretTuff("let x = match (true) { }; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 23,
      message: "A match needs at least one case.",
      context: "the match with no cases before its closing brace",
      why: "A match gives a value only through a case, so an empty match has none.",
      fix: "Add a case, such as case _ => 0;.",
    },
  });
});

test("interpretTuff accepts a block as a case body", () => {
  expect(interpretTuff("let x = match (true) { case true => { let y = 4; y }; case _ => 0; }; x")).toEqual({ ok: true, value: 4 });
});

test("interpretTuff accepts a match nested in a case body", () => {
  expect(interpretTuff("let x = match (true) { case true => match (false) { case true => 1; case _ => 2; }; case _ => 3; }; x")).toEqual({
    ok: true,
    value: 2,
  });
});

test("interpretTuff rejects division by zero in a case that does not run", () => {
  expect(interpretTuff("let x = match (true) { case true => 1; case _ => 1 / 0; }; x")).toEqual({
    ok: false,
    error: {
      kind: "division-by-zero",
      position: 51,
      message: "The divisor is zero, and division by zero is undefined.",
      context: 'the "/" operator at position 51 with a divisor of 0',
      why: "A quotient needs a non-zero divisor, because no number multiplied by zero gives a non-zero dividend.",
      fix: "Change the divisor to a non-zero number.",
    },
  });
});

test("interpretTuff rejects a match written as a statement followed by a semicolon", () => {
  expect(interpretTuff("match (true) { case _ => 1; }; 5")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 29,
      message: 'A ";" follows the final expression of a body.',
      context: 'the ";" at position 29',
      why: 'Only let declarations and assignments end with ";", and the final expression does not.',
      fix: 'Remove the ";", or declare the value with "let name = ...;" before it.',
    },
  });
});
