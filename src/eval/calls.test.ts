import { expect, test } from "bun:test";
import { ok } from "../errors.ts";
import { MAX_CALL_DEPTH } from "../error-builders.ts";
import { invokeFunction } from "./calls.ts";
import { type FunctionValue, type Scope } from "./values.ts";

test("invokeFunction: a call nested MAX_CALL_DEPTH levels deep is a CallTooDeep error, without running the body", () => {
  const callee: FunctionValue = { kind: "function", decl: { name: "f", params: [], returns: undefined, body: { kind: "number", value: 1 } }, visible: [] };
  const caller: Scope = { name: "", cell: { value: 0, moved: false }, mutable: false, calls: MAX_CALL_DEPTH };
  const result = invokeFunction(callee, [], { index: 0, text: "f" }, caller, () => ok(0));

  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.kind).toBe("CallTooDeep");
});
