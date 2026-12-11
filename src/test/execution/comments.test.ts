import { test, expect } from "bun:test";

import { executeTuff } from "../../index.ts";

test("// leading / 1 + 1 => 2 (a line comment leads the program)", () => {
  expect(executeTuff("// leading\n1 + 1")).toEqual({ isOk: true, value: 2 });
});
test("1 + /* two */ 1 => 2 (a block comment sits between tokens)", () => {
  expect(executeTuff("1 + /* two */ 1")).toEqual({ isOk: true, value: 2 });
});
test("100 // trailing => 100 (a line comment runs to the end of the line)", () => {
  expect(executeTuff("100 // trailing")).toEqual({ isOk: true, value: 100 });
});
test("/**/ 5 => 5 (an empty block comment is trivia)", () => {
  expect(executeTuff("/**/ 5")).toEqual({ isOk: true, value: 5 });
});
test("10 / 2 // halve => 5 (division still tokenizes; the comment follows it)", () => {
  expect(executeTuff("10 / 2 // halve")).toEqual({ isOk: true, value: 5 });
});
test('if ("/*" == "/*") 7 else 8 => 7 (comment shapes inside a string are string content)', () => {
  expect(executeTuff('if ("/*" == "/*") 7 else 8')).toEqual({
    isOk: true,
    value: 7,
  });
});
test("let c = '/'; c => 47 (a character literal's slash is not a comment)", () => {
  expect(executeTuff("let c = '/'; c")).toEqual({ isOk: true, value: 47 });
});
test("let x = 1; // binding, then x => 1 (a line comment sits between statements)", () => {
  expect(executeTuff("let x = 1; // binding\nx")).toEqual({
    isOk: true,
    value: 1,
  });
});
test("/* /* */ 1 => 1 (the first */ closes: block comments do not nest)", () => {
  expect(executeTuff("/* /* */ 1")).toEqual({ isOk: true, value: 1 });
});
test("/* nope => Err (an unterminated block comment fails the parse)", () => {
  const result = executeTuff("/* nope");
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("block comment");
    expect(result.error.message).toContain("not closed");
  }
});