import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileCycle, folderCycle } from "../scripts/check-structure.ts";

/** The layers that may import from each layer, with a layer always allowed to import itself. */
const ALLOWED = new Map<string, string[]>([
  ["core", []],
  ["lexer", ["core"]],
  ["evaluator/ast", ["lexer"]],
  ["evaluator/parse", ["core", "lexer", "evaluator/ast"]],
  ["evaluator/eval", ["core", "evaluator/ast"]],
  ["evaluator/validate", ["core", "evaluator/ast"]],
]);

/** Relative import specifiers, from both `import ... from` and bare `import "..."` forms. */
const IMPORT_PATTERN = /(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g;

const ROOT = resolve(import.meta.dir, "..");

/**
 * Names the layer a project-relative path belongs to.
 * @param path The path relative to the project root, with forward slashes.
 * @returns The layer name, or undefined if the path is outside every layer.
 */
function layerOf(path: string): string | undefined {
  return [...ALLOWED.keys()].find((layer) => path === layer || path.startsWith(`${layer}/`));
}

/**
 * Lists the non-test TypeScript files under a folder, at any depth.
 * @param folder The folder to walk.
 * @returns The absolute paths of the files.
 */
function sourceFilesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    const isSource = entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts");
    return isSource ? [path] : [];
  });
}

/**
 * Converts an absolute path to a project-relative path with forward slashes.
 * @param path The absolute path.
 * @returns The path relative to the project root.
 */
function projectPath(path: string): string {
  return relative(ROOT, path).split(sep).join("/");
}

test("each layer imports only from the layers it may depend on", () => {
  const violations: string[] = [];

  for (const folder of ["core", "lexer", "evaluator"]) {
    for (const file of sourceFilesUnder(join(ROOT, folder))) {
      const from = layerOf(projectPath(file));
      if (from === undefined) continue;

      for (const match of readFileSync(file, "utf8").matchAll(IMPORT_PATTERN)) {
        const spec = match[1];
        if (spec === undefined) continue;
        const to = layerOf(projectPath(resolve(dirname(file), spec)));
        if (to === undefined || to === from || ALLOWED.get(from)?.includes(to)) continue;
        violations.push(`${projectPath(file)} imports ${spec}, but ${from} may not depend on ${to}`);
      }
    }
  }
  expect(violations).toEqual([]);
});

test("the files and the folders they sit in form no import cycle", () => {
  expect(fileCycle(ROOT)).toBeUndefined();
  expect(folderCycle(ROOT)).toBeUndefined();
});
