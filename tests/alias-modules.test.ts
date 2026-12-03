import { expect, test } from "bun:test";
import { interpretTuffModules } from "../interpreter.ts";

test("a module's alias is resolved in that module, and its export is read by another module", () => {
  expect(interpretTuffModules(["main"], { main: "lib.x", lib: "type N = I32; out let x : N = 100;" })).toEqual({ ok: true, value: 100 });
});
