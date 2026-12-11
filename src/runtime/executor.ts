import type { Error as TuffError, Result } from "../types.ts";
import { err } from "../types.ts";
import type { Host } from "./host.ts";
import * as ts from "typescript";
import { Linter } from "eslint";
import config from "../../eslint.config.mjs";

// The project's lint rules apply to the generated code too: the Linter
// runs the project's own flat config — synchronously, because execute is
// synchronous — against the emitted text under a TypeScript filename, so
// the rules scoped to **/*.ts apply exactly as they apply to the
// project's own source. The config module is the single source: the same
// file the command-line lint reads.
const linter = new Linter();

// The config module's type is typescript-eslint's ConfigArray; eslint's
// Linter.verify expects its own Config shape — the two packages'
// LanguageOptions typings differ by an index signature, a drift between
// the packages' type declarations. The runtime shape is the flat config
// eslint consumes either way; the cast bridges the typings.
const lintConfig = config as Parameters<Linter["verify"]>[1];

// The rules the generated code categorically cannot satisfy: valid Tuff
// shapes the emitter mirrors faithfully trip them, and no emitter
// alignment reaches. @typescript-eslint/no-unused-vars flags bindings a
// Tuff program writes but never reads — a shadowed name, a moved copy,
// an is check whose pure operand the emission drops in favor of its
// constant — and no-useless-assignment flags a mut binding's
// initializer that an overwrite precedes any read of. Both judge data
// flow the emitter does not track. no-constant-binary-expression and
// no-constant-condition flag conditions and operands a valid Tuff
// program writes as literals — `if (true)`, `true && false` — which
// emission mirrors as written. Every other rule still gates the
// generated code: the emitter aligns its output to the ones it can trip
// — a const for a non-mut binding, a targeted disable on a mut-let line
// and on a discarded statement — and the rest it never trips.
const exemptRules = new Set([
  "@typescript-eslint/no-unused-vars",
  "no-useless-assignment",
  "no-constant-binary-expression",
  "no-constant-condition",
]);

// The emitted program is a function body — new Function's argument — so
// it is linted wrapped in the function shape it runs in: the host
// parameters the runtime injects, declared where the emitted references
// to them resolve. A program that never uses a host parameter leaves it
// unused — the exempt set above covers that class; every other rule
// still gates every line of the body. The lint target is TypeScript:
// the generated code is held to the project's TS rules, the same rules
// the project's own source carries.
const wrapperStart = "((process, args) => {\n";
const wrapperEnd = "\n})()";
const emittedPath = "tuff-emitted.ts";

/**
 * Runs emitted JavaScript with the host bindings injected. The emitted
 * code is linted with the project's ESLint rules before it runs; code
 * that breaks them is returned as an error — the Tuff source itself
 * checked cleanly, so the defect is in what emission produced. The
 * program's raw value (its final expression, or undefined when there is
 * none) is returned; mapping it to an exit code is the caller's job.
 * @param program - the emitted function body
 * @param host - the host bindings to inject
 * @returns the program's raw value, or a runtime error
 */
export function execute(
  program: string,
  host: Host,
): Result<unknown, TuffError> {
  try {
    const messages = linter.verify(
      wrapperStart + program + wrapperEnd,
      lintConfig,
      { filename: emittedPath },
    );
    const failures = messages.filter(
      (message) =>
        message.severity === 2 &&
        (message.ruleId === null || !exemptRules.has(message.ruleId))
    );
    const failure = failures[0];
    if (failure !== undefined) {
      const more =
        failures.length > 1 ? ` (+${failures.length - 1} more)` : "";
      return err({
        kind: "runtime",
        message: `The Tuff program's generated code fails the project's lint rules: ${failure.message} (${failure.ruleId ?? "lint"})${more}`,
        context:
          "the code emitted from the Tuff program, linted against the project's ESLint rules before execution",
        purpose:
          "The project's lint rules apply to the generated code: the Tuff source checked cleanly, so a failure here is a defect in what emission produced",
        fix: "Adjust the emitter so the generated code satisfies the project's lint rules — the reported rule and message name the break",
      });
    }

    const transpiledJS = ts.transpile(program, {
      target: ts.ScriptTarget.ESNext,
    });
    const programValue = new Function("process", "args", transpiledJS)(
      host.process,
      host.args,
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
