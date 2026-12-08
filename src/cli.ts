import { Err, Ok, type Result } from "./result.ts";
import type { Diagnostic } from "./diagnostic/diagnostic.ts";
import { executeTuff } from "./index.ts";

/** The help text the CLI prints for --help and for usage errors. */
const USAGE = `Usage: bun run tuff [--eval <source>] [file]

Runs a Tuff program and prints its numeric result.

Inputs:
  --eval <source>  run the given Tuff source snippet
  file             run the Tuff program in the given file
  (piped stdin)    run the program read from standard input

On success the result prints to stdout and the exit code is 0; on failure
the diagnostic prints to stderr and the exit code is 1.`;

/**
 * Builds a CLI-shaped diagnostic: the CLI has no source span, so the
 * complaint is about the invocation or its inputs rather than the program.
 * @param what - What is wrong.
 * @param why - Why it is an error.
 * @param fix - How to correct it.
 * @returns The diagnostic.
 */
function cliError(what: string, why: string, fix: string): Diagnostic {
  return {
    what,
    why,
    fix,
    message: `${what}: ${why}. Fix: ${fix}.`,
  };
}

/**
 * Resolves the program source from the CLI arguments: --eval wins, then a
 * file path, then piped standard input.
 * @param argv - The arguments after the script name.
 * @returns The source text or a diagnostic about the invocation.
 */
async function readSource(argv: readonly string[]): Promise<Result<string, Diagnostic>> {
  // --help and -h are answered before the program resolves, so --eval is the
  // only flag that reaches here; anything else dash-prefixed is a typo.
  for (const arg of argv) {
    if (arg.startsWith("--") && arg !== "--eval") {
      return Err(
        cliError(
          `Unknown option '${arg}'`,
          "the runner recognizes only --eval, and a typo'd flag would otherwise be silently ignored",
          "run 'bun run tuff --help' for usage",
        ),
      );
    }
  }
  const evalIndex = argv.indexOf("--eval");
  if (evalIndex !== -1) {
    const snippet = argv[evalIndex + 1];
    if (snippet === undefined || snippet.startsWith("--")) {
      return Err(
        cliError(
          "Expected a source snippet after '--eval'",
          "a flag with no snippet gives the CLI no program to run",
          'pass the snippet as the next argument, like --eval "1 + 2"',
        ),
      );
    }
    const stray = argv.filter((_, index) => index !== evalIndex && index !== evalIndex + 1);
    if (stray.length > 0) {
      return Err(
        cliError(
          `Unexpected argument '${stray[0]}'`,
          "the runner takes one program per invocation",
          "pass the snippet alone after --eval, or a single file path",
        ),
      );
    }
    return Ok(snippet);
  }
  const positionals = argv.filter((arg) => !arg.startsWith("-"));
  if (positionals.length > 1) {
    return Err(
      cliError(
        `Unexpected argument '${positionals[1]}'`,
        "the runner takes one program per invocation",
        "pass a single file path, or use --eval <source> for a snippet",
      ),
    );
  }
  const file = positionals[0];
  if (file !== undefined) {
    try {
      return Ok(await Bun.file(file).text());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return Err(
        cliError(
          `Cannot read '${file}'`,
          "the file could not be read from disk",
          `check that the path exists and is readable (${reason})`,
        ),
      );
    }
  }
  if (process.stdin.isTTY) {
    return Err(
      cliError(
        "No Tuff program was given",
        "the command line alone decides which program to run, and nothing usable was given",
        "pass a file path, --eval <source>, or pipe a program into standard input",
      ),
    );
  }
  const source = await Bun.stdin.text();
  if (source.trim() === "") {
    return Err(
      cliError(
        "Standard input held no program",
        "the command line alone decides which program to run, and standard input was empty",
        "pass a file path, --eval <source>, or pipe a program into standard input",
      ),
    );
  }
  return Ok(source);
}

/**
 * Prints a diagnostic to stderr in parts: what, why, fix, and the span when
 * the diagnostic locates source.
 * @param diagnostic - The diagnostic to print.
 */
function printDiagnostic(diagnostic: Diagnostic): void {
  console.error(diagnostic.what);
  console.error(`  why: ${diagnostic.why}`);
  console.error(`  fix: ${diagnostic.fix}`);
  if (diagnostic.span !== undefined) {
    console.error(`  at ${diagnostic.span.start}..${diagnostic.span.end}`);
  }
}

/**
 * Runs the CLI: resolve the program, execute it, and report the result or
 * the diagnostic.
 * @param argv - The arguments after the script name.
 * @returns The process exit code: 0 on success, 1 on failure.
 */
export async function main(argv: readonly string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const source = await readSource(argv);
  if (!source.ok) {
    printDiagnostic(source.error);
    return 1;
  }
  const result = executeTuff(source.value);
  if (!result.ok) {
    printDiagnostic(result.error);
    return 1;
  }
  console.log(result.value);
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
