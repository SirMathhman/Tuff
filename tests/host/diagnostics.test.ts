import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The exit code and standard error of one CLI run. */
interface CliRun {
  /** The process exit code. */
  code: number;
  /** The captured standard error. */
  err: string;
}

/**
 * Runs the CLI as a child process and returns its exit code and stderr.
 * @param args - The arguments after the script name.
 * @returns The exit code and captured standard error.
 */
async function runCli(args: string[]): Promise<CliRun> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], { stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  return { code, err: await new Response(proc.stderr).text() };
}

describe("diagnostic locations in the CLI", () => {
  test("points a multi-line file's error at its line and column with an excerpt", async () => {
    const file = join(tmpdir(), `tuff-diag-${Date.now()}.tuff`);
    await Bun.write(file, "fn get() => {\r\n  100\r\n}\r\n\r\nget()");
    try {
      const run = await runCli([file]);
      expect(run.code).toBe(1);
      expect(run.err).toContain(`--> ${file}:5:1`);
      expect(run.err).toContain("5 | get()");
      expect(run.err).toContain("  | ^^^");
      expect(run.err).toContain("identifier 'get' cannot appear here");
      expect(run.err).not.toContain(" at ");
    } finally {
      await rm(file, { force: true });
    }
  });

  test("names an --eval source as <eval>", async () => {
    const run = await runCli(["--eval", "1 +"]);
    expect(run.code).toBe(1);
    expect(run.err).toContain("--> <eval>:1:4");
  });
});
