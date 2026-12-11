import { checkModule, checkProgram } from "./compiler/check/checker.ts";
import {
  emitModule,
  emitProgram,
  outDeclarationNames,
} from "./compiler/emit/emitter.ts";
import { parseModule, parseTuff } from "./compiler/parse/parser.ts";
import { createHost } from "./runtime/host.ts";
import { execute } from "./runtime/executor.ts";
import { err, ok } from "./types.ts";
import type { Error, Result } from "./types.ts";
import type { Statement } from "./compiler/ast.ts";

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

/**
 * Compiles a set of modules and runs the entry module's. The entry's
 * path names one of the modules' keys, and its source parses as a
 * program — its value is its final expression. Every other module's
 * source parses as a module body: a fn-body statement list with `out`
 * open, its out declarations marking the module's record. A defect in
 * any module fails the call, its error's context naming the module.
 * Modules compile independently, and a qualified module path reads
 * another module's record — a member read gates against the module's
 * export list — while types stay single-file: a qualified name in a
 * type position resolves against the checking program's own tables.
 * The artifact runs the modules' record constructions in map order,
 * then the entry's body; a module reading another's record needs the
 * read module's construction standing first.
 * @param entry - the entry module's path, spelled as the modules' keys are
 * @param modules - the module set, keyed by each module's path joined with "::"
 * @param args - additional command-line arguments for the entry's run
 * @returns the entry module's value, or an error
 */
export function executeTuffModules(
  entry: string,
  modules: Record<string, string>,
  ...args: string[]
): Result<number, Error> {
  // The lookup asks own-property status, not just presence: a prototype
  // key like "constructor" would hand a function to the compiler as if
  // it were source text.
  const entrySource = Object.hasOwn(modules, entry)
    ? modules[entry]
    : undefined;
  if (entrySource === undefined) {
    return err({
      kind: "compile",
      message: `The Tuff module set does not include the entry module '${entry}'`,
      context: `executeTuffModules called with the entry ${JSON.stringify(entry)} and the modules ${JSON.stringify(Object.keys(modules))}`,
      purpose:
        "The entry module is the module the call compiles and runs, so its path must name one of the provided modules",
      fix: "Pass the entry module's path among the modules' keys, or point the entry at a module the set provides",
    });
  }
  // The entry parses as a program and every other module as a module
  // body; each defect is attributed to its module.
  const entryParsed = parseTuff(entrySource);
  if (!entryParsed.isOk) return err(withModule(entry, entryParsed.error));
  const bodies = new Map<string, Statement[]>();
  for (const [key, source] of Object.entries(modules)) {
    if (key === entry) continue;
    const parsed = parseModule(source);
    if (!parsed.isOk) return err(withModule(key, parsed.error));
    bodies.set(key, parsed.value);
  }
  // The module table: each module's path and the names its body marks
  // out — the record's members, and the export list a member read of
  // the module gates against.
  const moduleTable = new Map<string, string[]>();
  for (const [key, statements] of bodies) {
    moduleTable.set(key, outDeclarationNames(statements));
  }
  // The entry checks first — the program the call runs is the one defect
  // worth seeing first — and every module body follows, each against
  // the same table.
  const entryChecked = checkProgram(
    entrySource,
    entryParsed.value,
    moduleTable
  );
  if (!entryChecked.isOk) return err(withModule(entry, entryChecked.error));
  const checkedModules = new Map<string, Statement[]>();
  for (const [key, source] of Object.entries(modules)) {
    if (key === entry) continue;
    const statements = bodies.get(key);
    if (statements === undefined) continue;
    const checked = checkModule(source, statements, moduleTable);
    if (!checked.isOk) return err(withModule(key, checked.error));
    checkedModules.set(key, checked.value);
  }
  // The artifact: each module's record construction in map order, then
  // the entry's body.
  const parts: string[] = [];
  for (const [key, statements] of checkedModules) {
    parts.push(emitModule(key, statements));
  }
  parts.push(emitProgram(entryChecked.value));
  const host = createHost(args);
  const ran = execute(parts.join("\n"), host);
  if (!ran.isOk) return err(withModule(entry, ran.error));

  const programValue = ran.value;
  // The mapping executeTuff gives a program's value: a module with no
  // value exits with the code process.exit set, a boolean converts
  // C-style, and a finite integer passes through.
  const value = programValue === undefined ? host.getExitCode() : programValue;
  if (typeof value === "boolean") return ok(value ? 1 : 0);
  if (typeof value === "number" && Number.isInteger(value)) return ok(value);
  const evaluated =
    typeof value === "number"
      ? String(value)
      : `a value of type ${typeof value}`;
  return err({
    kind: "type",
    message: `The Tuff program's value must be a finite integer, but it evaluated to ${evaluated}`,
    context: `executeTuffModules running the module '${entry}': ${entrySource}`,
    purpose:
      "A Tuff program's value is its exit code, so it must be a finite integer",
    fix: "Make the Tuff program evaluate to a finite integer",
  });
}

// The error a module's failure carries: the stage's message, purpose,
// and fix pass through, and the context names the module the error came
// from.
function withModule(key: string, error: Error): Error {
  return {
    kind: error.kind,
    message: error.message,
    context: `The Tuff module '${key}': ${error.context}`,
    purpose: error.purpose,
    fix: error.fix,
  };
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