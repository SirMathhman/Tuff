import { checkProgram } from "./compiler/check/checker.ts";
import { emitProgram } from "./compiler/emitter.ts";
import { parseTuff } from "./compiler/parser.ts";
import { createHost } from "./runtime/host.ts";
import { execute } from "./runtime/executor.ts";
import { err, ok } from "./types.ts";
import type { Error, Result } from "./types.ts";

/**
 * Orchestrates the pipeline: compile (parse, check, emit), execute, then
 * map the program's value to a Result.
 * @param tuffSource - the program text
 * @param args - additional command-line arguments
 * @returns the program's exit code, or an error
 */
export function executeTuff(
  tuffSource: string,
  ...args: string[]
): Result<number, Error> {
  const parsed = parseTuff(tuffSource);
  if (!parsed.isOk) return err(parsed.error);
  const checked = checkProgram(tuffSource, parsed.value);
  if (!checked.isOk) return err(checked.error);
  const host = createHost(args);
  const ran = execute(emitProgram(checked.value), host);
  if (!ran.isOk) return err(ran.error);

  const programValue = ran.value;
  // A program with no value exits with the code process.exit set.
  const value = programValue === undefined ? host.getExitCode() : programValue;
  // A boolean value converts C-style: true exits 1, false exits 0.
  if (typeof value === "boolean") return ok(value ? 1 : 0);
  if (typeof value === "number" && Number.isInteger(value)) return ok(value);
  const evaluated =
    typeof value === "number"
      ? String(value)
      : `a value of type ${typeof value}`;
  return err({
    kind: "type",
    message: `The Tuff program's value must be a finite integer, but it evaluated to ${evaluated}`,
    context: `executeTuff running the Tuff program: ${tuffSource}`,
    purpose:
      "A Tuff program's value is its exit code, so it must be a finite integer",
    fix: "Make the Tuff program evaluate to a finite integer",
  });
}

// The self-running shape a compiled .ts file takes: the emitted body is
// the argument of an arrow the host bindings feed — the recording
// process stub and the argument vector, mirroring runtime/host.ts — and
// the value the body returns is mapped to an exit code the way
// executeTuff maps it: undefined takes the recorded process.exit code,
// a boolean converts C-style, a finite integer passes through, and
// anything else reports and exits 1. The artifact is self-contained:
// it cannot import the compiler's own modules, so the stub interface
// and the mapping mirror the runtime's rather than share them. The
// header disables the four rules the runtime gate exempts — valid Tuff
// shapes trip them — so a generated file inside the project tree keeps
// the command-line lint at zero errors.
const generatedHeader = [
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
];
const generatedFooter = [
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
];

/**
 * Compiles a Tuff program to the text of a standalone, self-running
 * TypeScript file: the checked program's emitted body wrapped in the
 * shape the constants above build — the host bindings fed to the arrow,
 * the returned value mapped to an exit code the way executeTuff maps
 * it — with a trailing newline. Nothing runs here; compilation only.
 * @param tuffSource - the program text
 * @returns the .ts file's text, or the parse or check error
 */
export function compileTuff(tuffSource: string): Result<string, Error> {
  const parsed = parseTuff(tuffSource);
  if (!parsed.isOk) return err(parsed.error);
  const checked = checkProgram(tuffSource, parsed.value);
  if (!checked.isOk) return err(checked.error);
  const body = emitProgram(checked.value);
  return ok([...generatedHeader, body, ...generatedFooter].join("\n") + "\n");
}