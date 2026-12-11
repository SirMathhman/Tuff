import { readFileSync, writeFileSync } from "node:fs";
import { compileTuff } from "./index.ts";

// The compile CLI: read a .tuff file, compile it with compileTuff, and
// write the self-running .ts beside the source — hello.tuff becomes
// hello.ts, overwritten. A compile error prints the four fields the
// pipeline's errors carry; a usage or read failure prints its message;
// both exit 1.
const target = process.argv[2];
if (target === undefined) {
  console.error("Usage: bun src/cli.ts <file.tuff>");
  process.exit(1);
}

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
  console.error(`error[${compiled.error.kind}]: ${compiled.error.message}`);
  console.error(`  context: ${compiled.error.context}`);
  console.error(`  why: ${compiled.error.purpose}`);
  console.error(`  fix: ${compiled.error.fix}`);
  process.exit(1);
}

const output = target.endsWith(".tuff")
  ? `${target.slice(0, -".tuff".length)}.ts`
  : `${target}.ts`;
writeFileSync(output, compiled.value);
console.log(`Wrote ${output}`);