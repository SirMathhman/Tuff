import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Most files, and most subdirectories, that one folder may hold. */
const FOLDER_LIMIT = 10;

/** Folder names skipped entirely: dependencies, version control, and dot-folders. */
const SKIPPED = new Set(["node_modules"]);

/** Relative import specifiers, from both `import ... from` and bare `import "..."` forms. */
const IMPORT_PATTERN = /(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g;

/**
 * Lists the entries of a folder that the check covers, skipping dot-folders and dependencies.
 * @param folder The folder to list.
 * @returns The entry names that are not skipped.
 */
function entriesOf(folder: string): string[] {
  return readdirSync(folder).filter((name) => !name.startsWith(".") && !SKIPPED.has(name));
}

/**
 * Collects every TypeScript file under a folder.
 * @param folder The folder to walk.
 * @returns The absolute paths of all .ts files beneath it.
 */
function tsFilesUnder(folder: string): string[] {
  const found: string[] = [];

  for (const name of entriesOf(folder)) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) found.push(...tsFilesUnder(path));
    else if (name.endsWith(".ts")) found.push(path);
  }
  return found;
}

/**
 * Lists every folder that is covered by the check, starting from a root.
 * @param folder The folder to start from.
 * @returns The folder and every folder beneath it.
 */
function foldersUnder(folder: string): string[] {
  const subfolders = entriesOf(folder)
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isDirectory());
  return [folder, ...subfolders.flatMap(foldersUnder)];
}

/**
 * Reports every folder that holds more than FOLDER_LIMIT files or subdirectories.
 * @param root The project root.
 * @returns One message per oversized folder.
 */
function folderProblems(root: string): string[] {
  const problems: string[] = [];

  for (const folder of foldersUnder(root)) {
    const entries = entriesOf(folder).map((name) => join(folder, name));
    const files = entries.filter((path) => !statSync(path).isDirectory()).length;
    const subdirectories = entries.length - files;
    const where = relative(root, folder) || ".";

    if (files > FOLDER_LIMIT) {
      problems.push(`${where} holds ${files} files; the limit is ${FOLDER_LIMIT}. Move some files into a subfolder.`);
    }

    if (subdirectories > FOLDER_LIMIT) {
      problems.push(
        `${where} holds ${subdirectories} subfolders; the limit is ${FOLDER_LIMIT}. Group some subfolders under a new folder.`,
      );
    }
  }
  return problems;
}

/**
 * Resolves the relative imports of one TypeScript file to the files they name.
 * @param file The absolute path of the importing file.
 * @param source The file's text.
 * @returns The absolute paths of the imported TypeScript files that exist.
 */
function importsOf(file: string, source: string): string[] {
  const targets: string[] = [];

  for (const match of source.matchAll(IMPORT_PATTERN)) {
    const spec = match[1];
    if (spec === undefined) continue;
    const target = resolve(dirname(file), spec);
    if (statSync(target, { throwIfNoEntry: false })?.isFile()) targets.push(target);
  }
  return targets;
}

/**
 * Finds one import cycle among the TypeScript files, if any exists.
 * @param files The absolute paths of all TypeScript files.
 * @returns The files on a cycle, in import order and repeating the first, or undefined if the graph is acyclic.
 */
function findCycle(files: string[]): string[] | undefined {
  const edges = new Map<string, string[]>();
  for (const file of files) edges.set(file, importsOf(file, readFileSync(file, "utf8")));

  const done = new Set<string>();
  const onStack: string[] = [];

  /**
   * Depth-first search that returns the first cycle it reaches.
   * @param file The file being visited.
   * @returns The cycle found beneath this file, or undefined.
   */
  function visit(file: string): string[] | undefined {
    const index = onStack.indexOf(file);
    if (index !== -1) return [...onStack.slice(index), file];
    if (done.has(file)) return undefined;

    onStack.push(file);

    for (const next of edges.get(file) ?? []) {
      const cycle = visit(next);
      if (cycle !== undefined) return cycle;
    }
    onStack.pop();
    done.add(file);
    return undefined;
  }

  for (const file of files) {
    const cycle = visit(file);
    if (cycle !== undefined) return cycle;
  }
  return undefined;
}

/**
 * Checks the project layout: no import cycles, and no folder over the file or subfolder limit.
 * Prints every problem and sets a failing exit code if there is one.
 */
function main(): void {
  const root = resolve(import.meta.dir, "..");
  const problems = folderProblems(root);

  const cycle = findCycle(tsFilesUnder(root));

  if (cycle !== undefined) {
    const chain = cycle.map((file) => relative(root, file).replaceAll("\\", "/")).join(" -> ");
    problems.push(`Import cycle: ${chain}. Break it by moving the shared code to a module both sides can import.`);
  }

  if (problems.length === 0) {
    console.log("Structure check passed: no import cycles, and every folder is within its limits.");
    return;
  }
  for (const problem of problems) console.error(`Structure check: ${problem}`);
  process.exitCode = 1;
}

main();
