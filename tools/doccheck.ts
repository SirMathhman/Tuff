/** A doc-rule violation found in a markdown file. */
export interface Violation {
  /** The file the violation was found in. */
  file: string;
  /** The 1-indexed line the violation is reported at. */
  line: number;
  /** What is wrong. */
  what: string;
  /** Why the rule exists. */
  why: string;
  /** How to fix it. */
  fix: string;
}

/** The maximum visible words a header or section may hold, excluding subsections. */
const MAX_SECTION_WORDS = 250;

/** The maximum items a single list may hold. */
const MAX_LIST_ITEMS = 10;

/**
 * Counts the visible words of a line: link URLs, list bullet markers, and
 * numbered-list markers are left out of the count.
 * @param line - The source line.
 * @returns The number of visible words.
 */
function visibleWords(line: string): number {
  const stripped = line
    .replace(/\(https?:\/\/[^)]*\)/g, "")
    .replace(/^\s*[-*]\s+/, "")
    .replace(/^\s*\d+\.\s+/, "");
  return (stripped.match(/\S+/g) ?? []).length;
}

/**
 * Checks one markdown file's text against the doc rules: every header and
 * section stays within the visible-word limit (subsections excluded), no list
 * exceeds the item limit, and no hand-made diagram (mermaid or ASCII arrows)
 * appears in a fenced block.
 * @param text - The file's full text.
 * @param file - The file's path, for reporting.
 * @returns The violations, in document order.
 */
export function checkText(text: string, file: string): Violation[] {
  const lines = text.split(/\r?\n/);
  const violations: Violation[] = [];
  let inFence = false;
  let fenceInfo = "";
  let fenceStart = 0;
  let arrowLine = 0;
  let sectionLine = 0;
  let sectionTitle = "";
  let sectionWords = 0;
  let listStart = 0;
  let listCount = 0;

  const flushSection = (): void => {
    if (sectionLine > 0 && sectionWords > MAX_SECTION_WORDS) {
      violations.push({
        file,
        line: sectionLine,
        what: `the section "${sectionTitle}" has ${sectionWords} visible words`,
        why: `every header and section is capped at ${MAX_SECTION_WORDS} visible words, excluding subsections`,
        fix: "condense the section, or move detail into a subsection",
      });
    }
    sectionLine = 0;
  };
  const flushList = (): void => {
    if (listCount > MAX_LIST_ITEMS) {
      const where = sectionTitle === "" ? "the document" : `"${sectionTitle}"`;
      violations.push({
        file,
        line: listStart,
        what: `a list in ${where} has ${listCount} items`,
        why: `no list may hold more than ${MAX_LIST_ITEMS} items`,
        fix: "group related items, or split the list across subsections",
      });
    }
    listCount = 0;
  };

  for (const [index, line] of lines.entries()) {
    const lineNo = index + 1;
    const fence = /^\s*```(\S*)\s*$/.exec(line);
    if (fence !== null) {
      if (!inFence) {
        inFence = true;
        fenceInfo = fence[1] ?? "";
        fenceStart = lineNo;
        arrowLine = 0;
      } else {
        inFence = false;
        if (fenceInfo === "mermaid") {
          violations.push({
            file,
            line: fenceStart,
            what: "a fenced block is a mermaid diagram",
            why: "hand-made diagrams are banned; a diagram must be rendered to an image and linked",
            fix: "render the diagram to an image file (SVG advised) and link it into the document",
          });
        } else if (arrowLine > 0) {
          violations.push({
            file,
            line: arrowLine,
            what: "a fenced block holds ASCII-art arrows",
            why: "hand-made diagrams are banned; a diagram must be rendered to an image and linked",
            fix: "render the diagram to an image file (SVG advised) and link it into the document",
          });
        }
      }
      continue;
    }
    if (inFence) {
      if (arrowLine === 0 && /-->|<--/.test(line)) arrowLine = lineNo;
      continue;
    }
    const header = /^(#{1,6})\s+(.*)/.exec(line);
    if (header !== null) {
      flushList();
      flushSection();
      sectionLine = lineNo;
      sectionTitle = (header[2] ?? "").trim();
      sectionWords = 0;
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      if (listCount === 0) listStart = lineNo;
      listCount += 1;
      sectionWords += visibleWords(line);
      continue;
    }
    flushList();
    sectionWords += visibleWords(line);
  }
  flushList();
  flushSection();
  return violations;
}

/**
 * Finds every markdown file in the repository, skipping dependency and
 * version-control directories.
 * @returns The file paths, sorted.
 */
async function scanMarkdown(): Promise<string[]> {
  const found: string[] = [];
  const glob = new Bun.Glob("**/*.md");
  for await (const match of glob.scan({ cwd: process.cwd() })) {
    if (!match.split(/[\\/]/).some((part) => part === "node_modules" || part === ".git")) {
      found.push(match);
    }
  }
  return found.sort();
}

/**
 * Runs the doc linter over the given files, or over every markdown file in
 * the repository when none are given, and reports each violation in parts.
 * @param argv - The file paths to check.
 * @returns The process exit code: 0 when clean, 1 on any violation.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const files = argv.length > 0 ? argv : await scanMarkdown();
  const violations: Violation[] = [];
  for (const file of files) {
    try {
      violations.push(...checkText(await Bun.file(file).text(), file));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      violations.push({
        file,
        line: 0,
        what: `Cannot read '${file}'`,
        why: "the file could not be read from disk",
        fix: `check that the path exists and is readable (${reason})`,
      });
    }
  }
  if (violations.length === 0) return 0;
  violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line}: ${violation.what}`);
    console.error(`  why: ${violation.why}`);
    console.error(`  fix: ${violation.fix}`);
  }
  console.error(`doccheck: ${violations.length} violation(s) across ${files.length} file(s)`);
  return 1;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
