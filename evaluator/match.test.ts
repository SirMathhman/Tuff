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
