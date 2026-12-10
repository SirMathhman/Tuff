import type { Error as TuffError, Result } from "../types.ts";
import { err } from "../types.ts";
import type { Host } from "./host.ts";

/**
 * Runs emitted JavaScript with the host bindings injected. The program's
 * raw value (its final expression, or undefined when there is none) is
 * returned; mapping it to an exit code is the caller's job.
 * @param program - the emitted function body
 * @param host - the host bindings to inject
 * @returns the program's raw value, or a runtime error
 */
export function execute(program: string, host: Host): Result<unknown, TuffError> {
  try {
    const programValue = new Function("process", "args", program)(
      host.process,
      host.args
    );
    return { isOk: true, value: programValue };
  } catch (e) {
    return err({
      kind: "runtime",
      message: e instanceof Error ? e.message : String(e),
      context: "execute running the compiled Tuff program",
      purpose: "The compiled program threw instead of running to completion",
      fix: "Fix the Tuff source that generated this code so it no longer throws",
    });
  }
}