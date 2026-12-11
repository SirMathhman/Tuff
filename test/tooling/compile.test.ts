import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "bun:test";

import { compileTuff } from "../../index.ts";

test('compileTuff("let x = 1; x") wraps the emitted body in the self-running shape', () => {
  expect(compileTuff("let x = 1; x")).toEqual({
    isOk: true,
    value: [
      "// Generated TypeScript from a Tuff program — edit the .tuff source, not this file.",
      "/* eslint-disable @typescript-eslint/no-unused-vars, no-useless-assignment, no-constant-binary-expression, no-constant-condition */",
      "interface ProcessStub {",
      "  exit(code: number): void;",
      "}",
      "",
      "let $exitCode = 0;",
      "const $hostProcess: ProcessStub = {",
      "  exit(code: number) {",
      "    $exitCode = code;",
      "  },",
      "};",
      'const $hostArgs: string[] = ["temp.exe", ...process.argv.slice(2)];',
      "const $programValue: unknown = ((process: ProcessStub, args: string[]) => {",
      "const x = 1;",
      "return x;",
      "})($hostProcess, $hostArgs);",
      "const $finalValue: unknown =",
      "  $programValue === undefined ? $exitCode : $programValue;",
      'if (typeof $finalValue === "boolean") {',
      "  process.exit($finalValue ? 1 : 0);",
      "}",
      'if (typeof $finalValue === "number" && Number.isInteger($finalValue)) {',
      "  process.exit($finalValue);",
      "}",
      "console.error(",
      '  "The Tuff program\'s value must be a finite integer, but it evaluated to " +',
      '    (typeof $finalValue === "number"',
      "      ? String($finalValue)",
      '      : "a value of type " + typeof $finalValue)',
      ");",
      "process.exit(1);",
      "",
    ].join("\n"),
  });
});

test('compileTuff("let x = ;") returns the parse error', () => {
  const compiled = compileTuff("let x = ;");
  expect(compiled.isOk).toBe(false);
  if (!compiled.isOk) {
    expect(compiled.error.kind).toBe("compile");
    expect(compiled.error.message).toContain("failed to parse");
  }
});

test('compileTuff("undefinedName") returns the check error', () => {
  const compiled = compileTuff("undefinedName");
  expect(compiled.isOk).toBe(false);
  if (!compiled.isOk) {
    expect(compiled.error.kind).toBe("compile");
    expect(compiled.error.message).toContain("undefined name");
  }
});

test('a compiled process.exit(3) runs as a .ts file and exits 3', () => {
  const compiled = compileTuff("process.exit(3)");
  expect(compiled.isOk).toBe(true);
  if (!compiled.isOk) return;
  const file = join(tmpdir(), "tuff-compile-test-exit.ts");
  writeFileSync(file, compiled.value);
  const ran = spawnSync(process.execPath, [file]);
  expect(ran.status).toBe(3);
});
test('compileTuff emits namespaced declarations under their $-mapped names', () => {
  const compiled = compileTuff("namespace Foo { out fn bar() => 5 } Foo::bar()");
  expect(compiled.isOk).toBe(true);
  if (!compiled.isOk) return;
  expect(compiled.value).toContain("function Foo$bar()");
  expect(compiled.value).toContain("return Foo$bar();");
});
