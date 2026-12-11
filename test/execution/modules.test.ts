import { test, expect } from "bun:test";

import { executeTuffModules } from "../../index.ts";

test("executeTuffModules('parent::Main', { 'parent::Main': '100' }) => 100 (the spec case)", () => {
  expect(
    executeTuffModules("parent::Main", { "parent::Main": "100" })
  ).toEqual({ isOk: true, value: 100 });
});
test("executeTuffModules('pkg::main', { 'pkg::main': '1 + 1', 'pkg::util': '2' }) => 2 (the entry runs while every module compiles)", () => {
  expect(
    executeTuffModules("pkg::main", {
      "pkg::main": "1 + 1",
      "pkg::util": "2",
    })
  ).toEqual({ isOk: true, value: 2 });
});
test("executeTuffModules('parent::Main', { 'other::Mod': '1' }) => Err (the entry must name a provided module)", () => {
  const result = executeTuffModules("parent::Main", { "other::Mod": "1" });
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("parent::Main");
  }
});
test("executeTuffModules('a::E', { 'a::E': '1', 'b::X': 'let s : Str = 1; 0' }) => Err (a defect in any module fails the call, attributed to its module)", () => {
  const result = executeTuffModules("a::E", {
    "a::E": "1",
    "b::X": "let s : Str = 1; 0",
  });
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.context).toContain("b::X");
  }
});
test("executeTuffModules('a::E', { 'a::E': 'let' }) => Err (the entry's own defect is attributed to the entry)", () => {
  const result = executeTuffModules("a::E", { "a::E": "let" });
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.context).toContain("a::E");
  }
});
test('executeTuffModules(\'a::E\', { \'a::E\': \'"s"\' }) => Err (a string entry value is never an exit code)', () => {
  const result = executeTuffModules("a::E", { "a::E": '"s"' });
  expect(result.isOk).toBe(false);
  if (!result.isOk) expect(result.error.kind).toBe("type");
});
test("executeTuffModules('parent::Main', { 'parent::Main': 'std::lib.x', 'std::lib': 'out let x = 100;' }) => 100 (the spec case: a qualified path reads the module's record)", () => {
  expect(
    executeTuffModules("parent::Main", {
      "parent::Main": "std::lib.x",
      "std::lib": "out let x = 100;",
    })
  ).toEqual({ isOk: true, value: 100 });
});
test("executeTuffModules('app::main', { 'app::main': 'std::lib.x', 'std::lib': 'let helper = 5; out let x = helper;' }) => 5 (a module body holds private declarations its out bindings read)", () => {
  expect(
    executeTuffModules("app::main", {
      "app::main": "std::lib.x",
      "std::lib": "let helper = 5; out let x = helper;",
    })
  ).toEqual({ isOk: true, value: 5 });
});
test("executeTuffModules('app::main', { 'app::main': 'std::lib.y', 'std::lib': 'out let x = 100;' }) => Err (a member read of a module gates against its export list)", () => {
  const result = executeTuffModules("app::main", {
    "app::main": "std::lib.y",
    "std::lib": "out let x = 100;",
  });
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("std::lib");
  }
});
test("executeTuffModules('app::main', { 'app::main': 'std::lib.helper', 'std::lib': 'let helper = 5; out let x = helper;' }) => Err (a private declaration stays out of the record)", () => {
  const result = executeTuffModules("app::main", {
    "app::main": "std::lib.helper",
    "std::lib": "let helper = 5; out let x = helper;",
  });
  expect(result.isOk).toBe(false);
  if (!result.isOk) {
    expect(result.error.kind).toBe("compile");
    expect(result.error.message).toContain("helper");
  }
});
test("executeTuffModules('app::main', { 'app::main': 'std::lib.x + std::math.y', 'std::lib': 'out let x = 5;', 'std::math': 'out let y = std::lib.x * 2;' }) => 15 (a module reads another's record: the constructions run in map order)", () => {
  expect(
    executeTuffModules("app::main", {
      "app::main": "std::lib.x + std::math.y",
      "std::lib": "out let x = 5;",
      "std::math": "out let y = std::lib.x * 2;",
    })
  ).toEqual({ isOk: true, value: 15 });
});
test("executeTuffModules('app::main', { 'app::main': 'std::lib.x', 'std::lib': 'out let x = 5; 99;' }) => 5 (a module's final expression evaluates and discards, the record replacing it)", () => {
  expect(
    executeTuffModules("app::main", {
      "app::main": "std::lib.x",
      "std::lib": "out let x = 5; 99;",
    })
  ).toEqual({ isOk: true, value: 5 });
});