// Fails when a directory holds more than LIMIT TypeScript files directly. Subdirectories are searched but not counted.
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

const LIMIT = 10;
const SKIPPED = new Set(["node_modules", ".git"]);

function visit(directory: string, violations: string[]): void {
  const entries = readdirSync(directory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".ts")).length;
  if (files > LIMIT) violations.push(`${relative(".", directory) || "."} holds ${files} files, the limit is ${LIMIT}`);
  for (const entry of entries) {
    if (entry.isDirectory() && !SKIPPED.has(entry.name)) visit(join(directory, entry.name), violations);
  }
}

const violations: string[] = [];
visit(".", violations);
if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  process.exit(1);
}
console.log(`layout ok: no directory holds more than ${LIMIT} TypeScript files`);
