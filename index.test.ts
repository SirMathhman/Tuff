import { test, expect } from "bun:test";

import { executeTuff } from "./index.ts";

test('executeTuff("") => 0', () => {
  expect(executeTuff("")).toEqual({ isOk: true, value: 0 });
});

test('executeTuff("args.length") => 1', () => {
  expect(executeTuff("args.length")).toEqual({ isOk: true, value: 1 });
});

test('executeTuff("args.length + args.length") => 2', () => {
  expect(executeTuff("args.length + args.length")).toEqual({
    isOk: true,
    value: 2,
  });
});

test('executeTuff("{ args.length }") => 1', () => {
  expect(executeTuff("{ args.length }")).toEqual({ isOk: true, value: 1 });
});