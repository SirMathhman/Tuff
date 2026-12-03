import { expect, test } from "bun:test";
import { interpretTuff } from "../interpreter.ts";

test("interpretTuff runs a while loop until its condition is false", () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual({ ok: true, value: 4 });
});

test("interpretTuff stops a while loop that never ends with an error", () => {
  expect(interpretTuff("let mut x = 0; while (true) { x += 1; } x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 15,
      message: "The while loop runs more than 1000000 iterations.",
      context: 'the "while" at position 15',
      why: "A loop whose condition never becomes false would never end, so the whole program has one iteration budget.",
      fix: "Make the condition false sooner by changing a value the body assigns.",
    },
  });
});

test("interpretTuff rejects a while body that is not a braced block", () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) x += 1; x")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 29,
      message: 'Expected "{" to start the body of "while".',
      context: 'the name "x" where the loop body should open',
      why: "The body of a while is a block of statements that runs on each iteration.",
      fix: "Write the body in braces after the condition, such as while (x < 2) { x += 1; }.",
    },
  });
});

test("interpretTuff shares one iteration budget across nested while loops", () => {
  expect(interpretTuff("let mut i = 0; while (i < 1001) { let mut j = 0; while (j < 1000) { j += 1; } i += 1; } i")).toEqual({
    ok: false,
    error: {
      kind: "invalid-source",
      position: 49,
      message: "The while loop runs more than 1000000 iterations.",
      context: 'the "while" at position 49',
      why: "A loop whose condition never becomes false would never end, so the whole program has one iteration budget.",
      fix: "Make the condition false sooner by changing a value the body assigns.",
    },
  });
});

test("interpretTuff reports division by zero inside a while body as an error", () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1 / 0; } x")).toEqual({
    ok: false,
    error: {
      kind: "division-by-zero",
      position: 38,
      message: "The divisor is zero, and division by zero is undefined.",
      context: 'the "/" operator at position 38 with a divisor of 0',
      why: "A quotient needs a non-zero divisor, because no number multiplied by zero gives a non-zero dividend.",
      fix: "Change the divisor to a non-zero number.",
    },
  });
});

test("interpretTuff rejects a literal division by zero in a while body that never runs", () => {
  expect(interpretTuff("let mut x = 0; while (false) { x += 1 / 0; } x")).toEqual({
    ok: false,
    error: {
      kind: "division-by-zero",
      position: 38,
      message: "The divisor is zero, and division by zero is undefined.",
      context: 'the "/" operator at position 38 with a divisor of 0',
      why: "A quotient needs a non-zero divisor, because no number multiplied by zero gives a non-zero dividend.",
      fix: "Change the divisor to a non-zero number.",
    },
  });
});
