import { expect, test } from "bun:test";
import { interpretTuffModules } from "../interpreter.ts";

test("interpretTuffModules interprets the entry module's source", () => {
  expect(interpretTuffModules(["main"], { main: "100" })).toEqual({ ok: true, value: 100 });
});

test("interpretTuffModules ignores the other modules, which no module imports", () => {
  expect(interpretTuffModules(["main"], { main: "100", other: "7" })).toEqual({ ok: true, value: 100 });
});

test("interpretTuffModules reads a nested module by its path", () => {
  expect(interpretTuffModules(["main", "inner"], { "main/inner": "100" })).toEqual({ ok: true, value: 100 });
});

test("interpretTuffModules reports an empty entry list", () => {
  const result = interpretTuffModules([], { main: "100" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("at least one");
});

test("interpretTuffModules reports an entry that the map does not give a source for", () => {
  const result = interpretTuffModules(["main"], { other: "7" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("main");
});

test("interpretTuffModules rejects a module name that contains a slash", () => {
  const result = interpretTuffModules(["a/b"], { "a/b": "100" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("module");
});
