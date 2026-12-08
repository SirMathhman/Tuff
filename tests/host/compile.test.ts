import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUS } from "../prelude.ts";

/** The outcome of one CLI or compiled-program process run. */
interface ProcessRun {
  code: number;
  out: string;
  err: string;
}

/**
 * Runs a command as a child process and collects its exit code and streams.
 * @param command - The argv of the process to run.
 * @returns The run's exit code and captured streams.
 */
async function run(command: string[]): Promise<ProcessRun> {
  const proc = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  return { code, out, err };
}

describe("compiling a Tuff file to JavaScript", () => {
  test("writes a standalone .js next to the source that runs to the program's result", async () => {
    const base = join(tmpdir(), `tuff-compile-${Date.now()}`);
    const source = `${base}.tuff`;
    await Bun.write(source, PLUS + "fn double(x : I32) : I32 => plus(x, x); double(21)");
    try {
      const compiled = await run(["bun", "src/cli.ts", "--compile", source]);
      expect(compiled.code).toBe(0);
      const ran = await run(["bun", `${base}.js`]);
      expect(ran.code).toBe(0);
      expect(ran.out.trim()).toBe("42");
    } finally {
      await rm(source, { force: true });
      await rm(`${base}.js`, { force: true });
    }
  });

  test("honors -o and forwards program arguments to the compiled file", async () => {
    const dir = join(tmpdir(), `tuff-compile-out-${Date.now()}`);
    const source = join(dir, "args.tuff");
    const output = join(dir, "nested-args.js");
    await Bun.write(source, "args[1].length");
    try {
      const compiled = await run(["bun", "src/cli.ts", "--compile", source, "-o", output]);
      expect(compiled.code).toBe(0);
      const ran = await run(["bun", output, "hello"]);
      expect(ran.code).toBe(0);
      expect(ran.out.trim()).toBe("5");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("reports a runtime failure of the compiled program on stderr with exit code 1", async () => {
    const base = join(tmpdir(), `tuff-compile-rt-${Date.now()}`);
    const source = `${base}.tuff`;
    await Bun.write(source, "args[5].length");
    try {
      const compiled = await run(["bun", "src/cli.ts", "--compile", source]);
      expect(compiled.code).toBe(0);
      const ran = await run(["bun", `${base}.js`]);
      expect(ran.code).toBe(1);
      expect(ran.err).toContain("Array index 5 is out of range");
    } finally {
      await rm(source, { force: true });
      await rm(`${base}.js`, { force: true });
    }
  });

  test("fails with a diagnostic and writes nothing when the program does not compile", async () => {
    const base = join(tmpdir(), `tuff-compile-bad-${Date.now()}`);
    const source = `${base}.tuff`;
    await Bun.write(source, "1 +");
    try {
      const compiled = await run(["bun", "src/cli.ts", "--compile", source]);
      expect(compiled.code).toBe(1);
      expect(compiled.err).toContain("Unexpected end of input");
      expect(await Bun.file(`${base}.js`).exists()).toBe(false);
    } finally {
      await rm(source, { force: true });
    }
  });

  test("rejects a --compile invocation without a file", async () => {
    const missing = await run(["bun", "src/cli.ts", "--compile"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Expected a Tuff file after '--compile'");
  });
});
