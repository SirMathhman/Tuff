import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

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
 * Finds one cycle in a directed graph, if any exists.
 * @param edges Each node mapped to the nodes it points at. A node missing from the map points at nothing.
 * @returns The nodes on a cycle, in order and repeating the first, or undefined if the graph is acyclic.
 */
function findCycle(edges: Map<string, string[]>): string[] | undefined {
  const done = new Set<string>();
  const onStack: string[] = [];

  /**
   * Depth-first search that returns the first cycle it reaches.
   * @param node The node being visited.
   * @returns The cycle found beneath this node, or undefined.
   */
  function visit(node: string): string[] | undefined {
    const index = onStack.indexOf(node);
    if (index !== -1) return [...onStack.slice(index), node];
    if (done.has(node)) return undefined;

    onStack.push(node);

    for (const next of edges.get(node) ?? []) {
      const cycle = visit(next);
      if (cycle !== undefined) return cycle;
    }
    onStack.pop();
    done.add(node);
    return undefined;
  }

  for (const node of edges.keys()) {
    const cycle = visit(node);
    if (cycle !== undefined) return cycle;
  }
  return undefined;
}

/**
 * Maps every TypeScript file under the root to the files it imports.
 * @param root The project root.
 * @returns The file import graph, keyed by absolute path.
 */
function fileEdges(root: string): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  for (const file of tsFilesUnder(root)) edges.set(file, importsOf(file, readFileSync(file, "utf8")));
  return edges;
}

/**
 * Names a folder by its path from the root, with forward slashes; the root itself is ".".
 * @param root The project root.
 * @param folder The folder's absolute path.
 * @returns The folder's name.
 */
function folderName(root: string, folder: string): string {
  return relative(root, folder).split(sep).join("/") || ".";
}

/**
 * Derives the folder graph from the file graph: a folder points at another when a file in it imports a file in the other.
 * @param root The project root.
 * @param files The file import graph.
 * @returns The folder import graph, without edges from a folder to itself.
 */
function folderEdges(root: string, files: Map<string, string[]>): Map<string, string[]> {
  const edges = new Map<string, string[]>();

  for (const [file, targets] of files) {
    const from = folderName(root, dirname(file));

    for (const target of targets) {
      const to = folderName(root, dirname(target));
      if (from === to) continue;
      const list = edges.get(from) ?? [];
      if (!list.includes(to)) list.push(to);
      edges.set(from, list);
    }
  }
  return edges;
}

/**
 * Finds one import cycle among the TypeScript files, if any exists.
 * @param root The project root.
 * @returns The files on a cycle, in import order and repeating the first, as project-relative paths, or undefined if none.
 */
export function fileCycle(root: string): string[] | undefined {
  return findCycle(fileEdges(root))?.map((file) => relative(root, file).split(sep).join("/"));
}

/**
 * Finds one cycle among the folders, where a folder depends on another when a file in it imports a file in the other.
 * @param root The project root.
 * @returns The folders on a cycle, in order and repeating the first, or undefined if the folders form no cycle.
 */
export function folderCycle(root: string): string[] | undefined {
  return findCycle(folderEdges(root, fileEdges(root)));
}

/**
 * Checks the project layout: no import cycles between files or between folders, and no folder over the file or subfolder limit.
 * Prints every problem and sets a failing exit code if there is one.
 */
function main(): void {
  const root = resolve(import.meta.dir, "..");
  const problems = folderProblems(root);

  const cycle = fileCycle(root);

  if (cycle !== undefined) {
    problems.push(`Import cycle: ${cycle.join(" -> ")}. Break it by moving the shared code to a module both sides can import.`);
  }

  const folders = folderCycle(root);

  if (folders !== undefined) {
    problems.push(`Folder cycle: ${folders.join(" -> ")}. Move the code that both folders share into a folder that neither of them depends on.`);
  }

  if (problems.length === 0) {
    console.log("Structure check passed: no import cycles, and every folder is within its limits.");
    return;
  }
  for (const problem of problems) console.error(`Structure check: ${problem}`);
  process.exitCode = 1;
}

if (import.meta.main) main();
