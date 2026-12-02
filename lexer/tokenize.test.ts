import { expect, test } from "bun:test";
import { tokenize } from "./tokenize.ts";

test("tokenize reports the position of an unexpected character", () => {
  expect(tokenize("1 $")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 2,
      message:
        'Unexpected character "$". Only digits, letters, _, + - * /, =, ;, &, !, <, >, parentheses and braces are allowed.',
      fix: "Remove the character, or replace it with a permitted one.",
    },
  });
});

test("tokenize reports overflow at the start of the literal", () => {
  expect(tokenize("1 + " + "9".repeat(400))).toMatchObject({
    ok: false,
    error: { kind: "overflow", position: 4 },
  });
});
