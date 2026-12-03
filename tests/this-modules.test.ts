import { expect, test } from "bun:test";
import { interpretTuffModules } from "../interpreter.ts";

test("this.lib.x does not read a module, since a module is imported rather than declared by the body", () => {
  const result = interpretTuffModules(["main"], { main: "this.lib.x", lib: "out let x = 100;" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("this.lib.x does not read a module imported only by an enclosing block", () => {
  const result = interpretTuffModules(["main"], { main: "{ this.lib.x }", lib: "out let x = 100;" });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("invalid-source");
});

test("this.lib reads a value that shadows an imported module of the same name", () => {
  expect(interpretTuffModules(["main"], { main: "{ let lib = 1; this.lib }", lib: "out let x = 100;" })).toEqual({ ok: true, value: 1 });
});

test("this.lib() calls the function lib in scope, even when a module is named lib", () => {
  expect(interpretTuffModules(["main"], { main: "fn lib() : I32 => 5; this.lib()", lib: "out let x = 1;" })).toEqual({ ok: true, value: 5 });
});
