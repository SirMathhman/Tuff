/**
 * Enforces a per-section word limit on ARCHITECTURE.md: the prose directly
 * under each header (up to the next header of any level) may not exceed 250
 * words. Fenced code blocks, inline code spans, and table rows are excluded —
 * they are grammar, identifiers, and structured data, not prose.
 *
 * @purpose Keeps the architecture document scannable by capping how much text sits under any single header.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const MAX_WORDS = 250;
const docPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "ARCHITECTURE.md",
);

// Strip the carriage return from CRLF files so `.`-based patterns see clean lines.
const lines = readFileSync(docPath, "utf8")
  .split("\n")
  .map((line) => line.replace(/\r$/, ""));

let section = "(top)";
let words = 0;
let inFence = false;
const violations = [];

const countSection = () => {
  if (words > MAX_WORDS) {
    violations.push(`${section}: ${words} words (max ${MAX_WORDS})`);
  }
};

for (const line of lines) {
  if (/^\s*(```|~~~)/.test(line)) {
    inFence = !inFence;
    continue;
  }
  if (inFence) {
    continue;
  }
  // Table rows are structured data, not prose.
  if (/^\s*\|/.test(line)) {
    continue;
  }
  const header = line.match(/^#{1,6}\s+(.*)$/);
  if (header !== null) {
    countSection();
    section = header[1];
    words = 0;
    continue;
  }
  // Strip inline code spans, then count the remaining prose words.
  const prose = line.replace(/`[^`]*`/g, "");
  words += prose.split(/\s+/).filter((word) => word.length > 0).length;
}
countSection();

if (violations.length > 0) {
  console.error("doc section limit exceeded:");
  for (const violation of violations) {
    console.error(`  ${violation}`);
  }
  process.exit(1);
}
console.log(`ok: no section exceeds ${MAX_WORDS} words`);
