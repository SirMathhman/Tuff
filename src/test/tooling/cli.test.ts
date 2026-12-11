import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "bun:test";

// The CLI smoke tests spawn the real entry — src/cli.ts, run from the
// repository root the gates run from — against fixtures in the OS temp
// dir, the shape compile.test.ts's spawn check already uses.

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ["src/cli.ts", ...args], {
    encoding: "utf8",
  });
}

test("the CLI compiles a folder's .tuff files into the out directory, mirroring subdirectory paths", () => {
  const root = mkdtempSync(join(tmpdir(), "tuff-cli-folder-"));
  const inDir = join(root, "in");
  const outDir = join(root, "out");
  mkdirSync(join(inDir, "nested"), { recursive: true });
  writeFileSync(join(inDir, "a.tuff"), "1;");
  writeFileSync(join(inDir, "nested", "b.tuff"), "2;");
  writeFileSync(join(inDir, "decoy.txt"), "not a .tuff file");
  const ran = runCli(inDir, outDir);
  expect(ran.status).toBe(0);
  expect(existsSync(join(outDir, "a.ts"))).toBe(true);
  expect(existsSync(join(outDir, "nested", "b.ts"))).toBe(true);
  expect(existsSync(join(outDir, "decoy.txt"))).toBe(false);
  const artifact = readFileSync(join(outDir, "a.ts"), "utf8");
  expect(artifact).toContain("// Generated TypeScript from a Tuff program");
});

test("the CLI exits 1 on a failing .tuff but still compiles the folder's healthy files", () => {
  const root = mkdtempSync(join(tmpdir(), "tuff-cli-failure-"));
  const inDir = join(root, "in");
  const outDir = join(root, "out");
  mkdirSync(inDir, { recursive: true });
  writeFileSync(join(inDir, "good.tuff"), "1;");
  writeFileSync(join(inDir, "bad.tuff"), "let s : Str = 1; 0;");
  const ran = runCli(inDir, outDir);
  expect(ran.status).toBe(1);
  expect(existsSync(join(outDir, "good.ts"))).toBe(true);
  expect(existsSync(join(outDir, "bad.ts"))).toBe(false);
  expect(ran.stderr).toContain("bad.tuff");
  expect(ran.stderr).toContain("error[");
});