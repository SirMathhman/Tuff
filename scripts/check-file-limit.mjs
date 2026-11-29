import { readdirSync, statSync } from "node:fs";
import path from "node:path";

const MAX_FILES_PER_DIRECTORY = 10;
const EXCLUDED_DIRECTORIES = new Set(["node_modules"]);

/**
 * Recursively collects every directory under the given root.
 *
 * @param dir - The directory to start from.
 * @returns Absolute paths of the directory and all of its subdirectories.
 * @purpose Gives the checker the full set of directories to validate.
 */
function collectDirectories(dir) {
  const directories = [dir];
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".") || EXCLUDED_DIRECTORIES.has(entry)) {
      continue;
    }
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      directories.push(...collectDirectories(fullPath));
    }
  }
  return directories;
}

/**
 * Counts the regular files directly inside a directory, ignoring hidden files.
 *
 * @param dir - The directory to count.
 * @returns The number of non-hidden regular files in the directory.
 * @purpose Provides the per-directory total compared against the limit.
 */
function countFiles(dir) {
  return readdirSync(dir).filter((entry) => {
    if (entry.startsWith(".")) {
      return false;
    }
    return statSync(path.join(dir, entry)).isFile();
  }).length;
}

const root = process.cwd();
let violations = 0;
for (const directory of collectDirectories(root)) {
  const count = countFiles(directory);
  if (count > MAX_FILES_PER_DIRECTORY) {
    violations += 1;
    console.error(
      `error: ${path.relative(root, directory)} has ${count} files (max ${MAX_FILES_PER_DIRECTORY})`,
    );
  }
}
if (violations > 0) {
  process.exit(1);
}
console.log(`ok: no directory exceeds ${MAX_FILES_PER_DIRECTORY} files`);
