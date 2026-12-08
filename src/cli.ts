import { Err, Ok, type Result } from "./result.ts";
import type { Diagnostic } from "./diagnostic/diagnostic.ts";
import { executeTuff } from "./index.ts";

/** The help text the CLI prints for --help and for usage errors. */
const USAGE = `Usage: bun run tuff [--eval <source>] [file] [args...]

Runs a Tuff program and prints its numeric result.

Inputs:
  --eval <source>  run the given Tuff source snippet
  file             run the Tuff program in the given file
  args             forwarded to the program's builtin 'args' array
  (piped stdin)    run the program read from standard input

The program reads its arguments through 'args', whose first element is the
placeholder program name; an argument may not start with '--'.

On success the result prints to stdout and the exit code is 0; on failure
the diagnostic prints to stderr and the exit code is 1.`;

/** A resolved program: its source text and the arguments forwarded to it. */
interface ProgramInput {
  /** The program's source text. */
  source: string;
  /** The arguments forwarded to the program's builtin 'args' array, in order. */
  args: string[];
}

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
 * Resolves the program source and its forwarded arguments from the CLI
 * arguments: --eval wins, then a file path, then piped standard input. Every
 * argument after the resolved program is forwarded to it, in order.
 * @param argv - The arguments after the script name.
 * @returns The resolved program, or a diagnostic about the invocation.
 */
async function readSource(argv: readonly string[]): Promise<Result<ProgramInput, Diagnostic>> {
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
    // Every other argument is forwarded to the program, in order.
    const args = argv.filter((_, index) => index !== evalIndex && index !== evalIndex + 1);
    return Ok({ source: snippet, args });
  }
  const fileIndex = argv.findIndex((arg) => !arg.startsWith("-"));
  const file = fileIndex === -1 ? undefined : argv[fileIndex];
  if (file !== undefined) {
    try {
      return Ok({ source: await Bun.file(file).text(), args: argv.slice(fileIndex + 1) });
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
  return Ok({ source, args: [] });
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
 * Runs the CLI: resolve the program, execute it with the forwarded arguments,
 * and report the result or the diagnostic.
 * @param argv - The arguments after the script name.
 * @returns The process exit code: 0 on success, 1 on failure.
 */
export async function main(argv: readonly string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const input = await readSource(argv);
  if (!input.ok) {
    printDiagnostic(input.error);
    return 1;
  }
  const result = executeTuff(input.value.source, {}, input.value.args);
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
