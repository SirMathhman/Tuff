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

test("interpretTuffModules reads an export of another module with module.name", () => {
  expect(interpretTuffModules(["main"], { main: "lib.x", lib: "out let x = 100;" })).toEqual({ ok: true, value: 100 });
});

test("interpretTuffModules rejects a read of a declaration that the module does not mark out", () => {
  const result = interpretTuffModules(["main"], { main: "lib.x", lib: "let x = 100;" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("does not export");
});

test("interpretTuffModules rejects an assignment to an export of another module", () => {
  const result = interpretTuffModules(["main"], { main: "lib.x = 5; 1", lib: "out let mut x = 100;" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("cannot be assigned");
});

test("interpretTuffModules rejects modules that read one another in a cycle", () => {
  const result = interpretTuffModules(["main"], { main: "lib.x", lib: "out let x = main.y; " });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("module");
});

test("interpretTuffModules reads an export into a let declaration", () => {
  expect(interpretTuffModules(["main"], { main: "let y = lib.x; y + 1", lib: "out let x = 100;" })).toEqual({ ok: true, value: 101 });
});

test("interpretTuffModules does not load a module whose name a local let shadows", () => {
  expect(interpretTuffModules(["main"], { main: "struct P { x : Int } let lib = P { x : 3 }; lib.x", lib: "1 +" })).toEqual({ ok: true, value: 3 });
});

test("interpretTuffModules names the module in the context of an error inside it", () => {
  const result = interpretTuffModules(["main"], { main: "lib.x", lib: "let x = true + 1;" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.context).toContain("\"lib\"");
});

test("interpretTuffModules reads an export from inside a function body", () => {
  expect(interpretTuffModules(["main"], { main: "fn f() : Int => lib.x; f()", lib: "out let x = 7;" })).toEqual({ ok: true, value: 7 });
});

test("interpretTuffModules rejects a module that reads itself as a cycle", () => {
  const result = interpretTuffModules(["main"], { main: "main.x" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("module");
});

test("interpretTuffModules reads an export of a nested module with module::path.name", () => {
  expect(interpretTuffModules(["main", "foo"], { "main/foo": "lib::bar.x", "lib/bar": "out let x = 100;" })).toEqual({ ok: true, value: 100 });
});

test("interpretTuffModules names a missing nested module by its path, not its key", () => {
  const result = interpretTuffModules(["main"], { main: "lib::bar.x" });
  expect(result.ok).toBe(false);

  if (!result.ok) {
    expect(result.error.kind).toBe("module");
    expect(result.error.context).toContain("lib::bar");
    expect(result.error.context).not.toContain("lib/bar");
  }
});

test("interpretTuffModules writes no slash in an error about a path that is not a module", () => {
  const result = interpretTuffModules(["main"], { main: "enum Color { Red } Color::Red.x" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(JSON.stringify(result.error)).not.toContain("/");
});
