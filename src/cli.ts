import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { compileTuff } from "./index.ts";
import type { Error as TuffError } from "./types.ts";

// The compile CLI in two shapes the first argument decides: a file
// compiles that program and writes the self-running .ts beside its
// source — hello.tuff becomes hello.ts, overwritten; a folder walks
// every .tuff beneath it — subdirectories included — in sorted order,
// and mirrors each file's path inside the out directory, creating
// directories as needed: a/b/x.tuff becomes <out>/a/b/x.ts. Every file
// in a folder run compiles even when others fail — each failure prints
// the error's four fields under its path — and the run exits 1 when any
// file failed. A usage or read failure prints its message and exits 1.
const target = process.argv[2];
if (target === undefined) {
  console.error("Usage: bun src/cli.ts <file.tuff> or <folder> <out-dir>");
  process.exit(1);
}

// A failed compile prints the error's four fields under the path of the
// file that failed.
function reportCompileFailure(path: string, error: TuffError): void {
  console.error(`${path}: error[${error.kind}]: ${error.message}`);
  console.error(`  context: ${error.context}`);
  console.error(`  why: ${error.purpose}`);
  console.error(`  fix: ${error.fix}`);
}

// Every .tuff beneath a folder, subdirectories walked, so a folder run
// reaches a nested stdlib; the caller sorts the list for a fixed order.
function collectTuffFiles(folder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...collectTuffFiles(path));
    else if (entry.name.endsWith(".tuff")) found.push(path);
  }
  return found;
}

let isDirectory: boolean;
try {
  isDirectory = statSync(target).isDirectory();
} catch (e) {
  console.error(
    `Cannot read '${target}': ${e instanceof Error ? e.message : String(e)}`
  );
  process.exit(1);
}

if (isDirectory) {
  const outDir = process.argv[3];
  if (outDir === undefined) {
    console.error("Usage: bun src/cli.ts <folder> <out-dir>");
    process.exit(1);
  }
  let files: string[];
  try {
    files = collectTuffFiles(target).sort();
  } catch (e) {
    console.error(
      `Cannot read '${target}': ${e instanceof Error ? e.message : String(e)}`
    );
    process.exit(1);
  }
  if (files.length === 0) {
    console.log(`No .tuff files found under '${target}'`);
    process.exit(0);
  }
  let failures = 0;
  for (const path of files) {
    const mirrored = relative(target, path);
    const output = join(outDir, `${mirrored.slice(0, -".tuff".length)}.ts`);
    let source: string;
    try {
      source = readFileSync(path, "utf8");
    } catch (e) {
      console.error(
        `Cannot read '${path}': ${e instanceof Error ? e.message : String(e)}`
      );
      failures += 1;
      continue;
    }
    const compiled = compileTuff(source);
    if (!compiled.isOk) {
      reportCompileFailure(path, compiled.error);
      failures += 1;
      continue;
    }
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, compiled.value);
    console.log(`Wrote ${output}`);
  }
  if (failures > 0) process.exit(1);
} else {
  let source: string;
  try {
    source = readFileSync(target, "utf8");
  } catch (e) {
    console.error(
      `Cannot read '${target}': ${e instanceof Error ? e.message : String(e)}`
    );
    process.exit(1);
  }
  const compiled = compileTuff(source);
  if (!compiled.isOk) {
    reportCompileFailure(target, compiled.error);
    process.exit(1);
  }
  const output = target.endsWith(".tuff")
    ? `${target.slice(0, -".tuff".length)}.ts`
    : `${target}.ts`;
  writeFileSync(output, compiled.value);
  console.log(`Wrote ${output}`);
}