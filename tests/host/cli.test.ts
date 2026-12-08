import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUS } from "../prelude.ts";

/** The outcome of one CLI process run. */
interface CliRun {
  code: number;
  out: string;
  err: string;
}

/**
 * Runs the CLI as a child process with the given arguments and standard
 * input, and collects its exit code, stdout, and stderr.
 * @param args - The arguments after the script name.
 * @param stdin - The text piped into standard input.
 * @returns The run's exit code and captured streams.
 */
async function runCli(args: string[], stdin = ""): Promise<CliRun> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(stdin);
  proc.stdin.end();
  const code = await proc.exited;
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  return { code, out, err };
}

describe("the tuff command-line interface", () => {
  test("runs a --eval snippet and prints its result", async () => {
    const run = await runCli([
      "--eval",
      PLUS + "fn add(first : I32, second : I32) : I32 => plus(first, second); add(3, 4)",
    ]);
    expect(run.code).toBe(0);
    expect(run.out.trim()).toBe("7");
  });

  test("runs a program file", async () => {
    const file = join(tmpdir(), `tuff-cli-${Date.now()}.tuff`);
    await Bun.write(file, PLUS + "fn double(x : I32) : I32 => plus(x, x); double(21)");
    try {
      const run = await runCli([file]);
      expect(run.code).toBe(0);
      expect(run.out.trim()).toBe("42");
    } finally {
      await Bun.file(file).delete();
    }
  });

  test("reads a program from standard input", async () => {
    const run = await runCli([], "1 + 2");
    expect(run.code).toBe(0);
    expect(run.out.trim()).toBe("3");
  });

  test("reports a program failure on stderr with exit code 1", async () => {
    const run = await runCli(["--eval", "let n = 5; n(3)"]);
    expect(run.code).toBe(1);
    expect(run.err).toContain("Cannot call a value of type I32");
    expect(run.err).toContain("why:");
    expect(run.err).toContain("fix:");
  });

  test("reports CLI errors for a missing file, empty input, and --help", async () => {
    const missing = await runCli(["no-such-file.tuff"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Cannot read 'no-such-file.tuff'");
    const empty = await runCli([]);
    expect(empty.code).toBe(1);
    expect(empty.err).toContain("Standard input held no program");
    const help = await runCli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("Usage:");
  });

  test("rejects unknown flags but forwards arguments after the program", async () => {
    const typo = await runCli(["--evl", "1 + 1"]);
    expect(typo.code).toBe(1);
    expect(typo.err).toContain("Unknown option '--evl'");
    const ignored = await runCli(["--eval", "1 + 1", "extra"]);
    expect(ignored.code).toBe(0);
    expect(ignored.out.trim()).toBe("2");
    const file = join(tmpdir(), `tuff-cli-args-${Date.now()}.tuff`);
    await Bun.write(file, "let k : USize = 1; if (k < args.length) args[k].length else k");
    try {
      const run = await runCli([file, "hello"]);
      expect(run.code).toBe(0);
      expect(run.out.trim()).toBe("5");
    } finally {
      await Bun.file(file).delete();
    }
  });
});
