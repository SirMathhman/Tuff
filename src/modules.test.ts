import { expect, test } from "bun:test";
import { interpretTuffModules } from "./index.ts";
import { ok } from "./errors.ts";

test("interpretTuffModules('main', { main: 'lib.x', lib: 'out let x = 1;' }) returns Ok(1)", () => {
  expect(interpretTuffModules("main", { main: "lib.x", lib: "out let x = 1;" })).toEqual(ok(1));
});

test("interpretTuffModules: a name lib does not mark out is an UndefinedField error", () => {
  const result = interpretTuffModules("main", { main: "lib.y", lib: "let y = 2; out let x = 1;" });

  expect(!result.ok && result.error.kind).toBe("UndefinedField");
});

test("interpretTuffModules: out before anything but let is an InvalidTerm error", () => {
  const result = interpretTuffModules("main", { main: "lib.x", lib: "out x = 1;" });

  expect(!result.ok && result.error.kind).toBe("InvalidTerm");
});
