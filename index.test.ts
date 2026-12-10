import { test, expect } from "bun:test";

import { executeTuff } from "./index.ts";

test('executeTuff("") => 0', () => {
  expect(executeTuff("")).toEqual({ isOk: true, value: 0 });
});