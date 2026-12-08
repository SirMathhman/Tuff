import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Err, Ok, type Result } from "./result.ts";
import type { Diagnostic } from "./diagnostic/diagnostic.ts";
import { compileTuffToJS } from "./index.ts";

/** The runtime module the generated program imports, resolved from this file. */
const RUNTIME_MODULE = fileURLToPath(new URL("./runtime/runtime.ts", import.meta.url));

/**
 * Wraps a compiled function body in a self-contained program: it builds the
 * runtime from the process arguments, runs the body with a stand-in 'process'
 * that records the exit value, and prints that value the way the CLI does.
 * @param body - The compiled function body from the compiler.
 * @returns The program's JavaScript source, ready to bundle.
 */
function programSource(body: string): string {
  return [
    `import { createRuntime } from ${JSON.stringify(RUNTIME_MODULE)};`,
    `const $rt = createRuntime({}, ["program.exe", ...process.argv.slice(2)]);`,
    `function $main(process) {`,
    body,
    `}`,
    `let $value;`,
    `try {`,
    `  $main({ exit(code) { $value = code; } });`,
    `} catch (error) {`,
    `  console.error(error && error.diagnostic ? error.diagnostic.message : String(error));`,
    `  process.exitCode = 1;`,
    `}`,
    `if ($value !== undefined) console.log($value);`,
  ].join("\n");
}

/**
 * Compiles a Tuff source string into a standalone JavaScript module: the
 * compiled program and the runtime it needs, bundled into one file that runs
 * with Bun or Node-compatible tooling and needs no Tuff checkout at run time.
 * @param tuffSource - The Tuff source code to compile.
 * @returns The bundled JavaScript module, or a diagnostic error.
 */
export async function compileToModule(tuffSource: string): Promise<Result<string, Diagnostic>> {
  const body = compileTuffToJS(tuffSource);
  if (!body.ok) return body;
  const dir = await mkdtemp(join(tmpdir(), "tuff-compile-"));
  try {
    const entry = join(dir, "program.js");
    await Bun.write(entry, programSource(body.value));
    const built = await Bun.build({ entrypoints: [entry], target: "bun", format: "esm" });
    const output = built.outputs[0];
    if (!built.success || output === undefined) {
      const reason = built.logs.map((log) => log.message).join("; ");
      return Err({
        what: "Bundling the compiled program failed",
        why: reason === "" ? "the bundler reported no detail" : reason,
        fix: "report this as a bug in the compiler",
        message: `Bundling the compiled program failed: ${reason}. Fix: report this as a bug in the compiler.`,
      });
    }
    return Ok(await output.text());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
