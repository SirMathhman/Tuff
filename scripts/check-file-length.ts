import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const MAX_CODE_LINES = 2000;
const SKIPPED = ["node_modules", ".git"];

/**
 * Counts the lines that hold code: a line counts when a token on it is not part of a comment.
 * @param fileName - The file name, used to choose how the source is parsed.
 * @param text - The file contents.
 * @returns The number of lines that contain at least one code token.
 */
function codeLineCount(fileName: string, text: string): number {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const lines = new Set<number>();

  const visit = (node: ts.Node): void => {
    const children = node.getChildren(file).filter((child) => child.kind !== ts.SyntaxKind.JSDoc);

    if (children.length > 0) {
      children.forEach(visit);

      return;
    }

    if (node.kind === ts.SyntaxKind.EndOfFileToken) {
      return;
    }

    const first = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
    const last = file.getLineAndCharacterOfPosition(node.getEnd()).line;

    Array.from({ length: last - first + 1 }, (_, offset) => first + offset).forEach((line) => lines.add(line));
  };

  visit(file);

  return lines.size;
}

/**
 * Lists every TypeScript file under a directory, skipping dependency and VCS folders.
 * @param dir - The directory to search.
 * @returns The paths of the .ts files found.
 */
function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).reduce<string[]>((acc, entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return SKIPPED.includes(entry.name) ? acc : [...acc, ...tsFiles(full)];
    }

    return entry.name.endsWith(".ts") ? [...acc, full] : acc;
  }, []);
}

const violations = tsFiles(process.cwd()).flatMap((file) => {
  const count = codeLineCount(file, readFileSync(file, "utf8"));

  return count > MAX_CODE_LINES ? [`${file} has ${count} code lines (max ${MAX_CODE_LINES})`] : [];
});

violations.forEach((violation) => console.error(violation));

process.exitCode = violations.length === 0 ? 0 : 1;
