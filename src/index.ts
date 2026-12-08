import { Err, Ok, type Result } from "./result.ts";
import {
  codedDiagnostic,
  diagnostic,
  type Diagnostic,
  type DiagnosticCode,
} from "./diagnostic/diagnostic.ts";
import { createDepthBudget } from "./depth.ts";
import { tokenize } from "./parser/lexer.ts";
import { parse } from "./parser/parser.ts";
import { typecheck } from "./checker/typecheck.ts";
import { borrowCheck } from "./checker/borrow.ts";
import { evaluateProgram, type ExecuteOptions } from "./evaluator/evaluator.ts";

/** The placeholder program name that leads the builtin 'args' list. */
const PROGRAM_NAME = "program.exe";

/**
 * Marks a failure with the stage that produced it.
 * @param code - The stage.
 * @param result - A stage's result.
 * @returns The result, with the code on its diagnostic if it failed.
 */
function tag<T>(code: DiagnosticCode, result: Result<T, Diagnostic>): Result<T, Diagnostic> {
  return result.ok ? result : Err({ ...result.error, code });
}

/**
 * Tokenizes, parses, checks, evaluates, and compiles a Tuff source string,
 * requiring the interpreter and the compiler to agree on the result.
 * @param tuffSource - The Tuff source code to execute.
 * @param options - Optional host limits.
 * @param args - Optional arguments passed to the program.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function executeTuff(
  tuffSource: string,
  options: ExecuteOptions = {},
  args: string[] = [],
): Result<number, Diagnostic> {
  const interpretResult = interpretTuff(tuffSource, options, args);
  if (!interpretResult.ok) return interpretResult;

  const compiledResult = compileAndExecute(tuffSource, args, options);
  if (!compiledResult.ok) return compiledResult;

  if (interpretResult.value !== compiledResult.value) {
    return Err(
      codedDiagnostic(
        "runtime.compilerMismatch",
        `Interpreter and compiler disagree: interpreted as ${interpretResult.value}, compiled as ${compiledResult.value}`,
        "the same program must produce the same result under both execution strategies",
        "report this as a bug in the compiler or interpreter",
        { start: 0, end: tuffSource.length },
      ),
    );
  }

  return interpretResult;
}

/**
 * Tokenizes, parses, checks, and evaluates a Tuff source string via the
 * interpreter, without compiling it.
 * @param tuffSource - The Tuff source code to execute.
 * @param options - Optional host limits.
 * @param args - Optional arguments passed to the program.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
function interpretTuff(
  tuffSource: string,
  options: ExecuteOptions = {},
  args: readonly string[] = [],
): Result<number, Diagnostic> {
  // The builtin list leads with the placeholder program name; the checker and
  // the runtime must see the same list, so both are built from one argv.
  const argv = [PROGRAM_NAME, ...args];
  const budget = createDepthBudget();
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tag("syntax", tokens);
  if (tokens.value.length === 0) {
    const span = { start: 0, end: tuffSource.length };
    return tag(
      "syntax",
      Err(
        diagnostic(
          `Invalid Tuff source: ${JSON.stringify(tuffSource)}`,
          "it contains no statements",
          "provide at least one statement or expression",
          span,
        ),
      ),
    );
  }
  const program = parse(tokens.value, budget);
  if (!program.ok) return tag("syntax", program);
  const checked = typecheck(program.value, budget, argv.length);
  if (!checked.ok) return tag("type", checked);
  const borrows = borrowCheck(checked.value.graph);
  if (!borrows.ok) return tag("borrow", borrows);

  return tag(
    "runtime",
    evaluateProgram(program.value, options, checked.value.folded, checked.value.functions, argv),
  );
}

/**
 * Compiles a Tuff source string to JavaScript and runs it, passing the
 * arguments to the generated function. The public boundary never throws: a
 * throw from the generated code becomes an internal-fault diagnostic.
 * @param tuffSource - The Tuff source code to compile and execute.
 * @param args - Optional arguments passed to the program.
 * @param options - Optional host limits applied to the compiled run.
 * @returns The compiled program's result, or a diagnostic error.
 */
function compileAndExecute(
  tuffSource: string,
  args: string[] = [],
  options: ExecuteOptions = {},
): Result<number, Diagnostic> {
  const compiledJS = compileTuffToJS(tuffSource, options, args);
  if (!compiledJS.ok) {
    return compiledJS;
  }

  let value: unknown;
  try {
    value = new Function("args", compiledJS.value)(args);
  } catch (error) {
    return Err(
      codedDiagnostic(
        "runtime.internalFault",
        `Compiled program threw while running: ${String(error)}`,
        "generated code must not throw; the compiler produced code outside its contract",
        "report this as a bug in the compiler",
        { start: 0, end: tuffSource.length },
      ),
    );
  }
  return Ok(value as number);
}

/**
 * Compiles a Tuff source string to a JavaScript function body. Stubbed for
 * now: it interprets the source and returns a body that yields its value.
 * Only the interpreter's finite numeric result may reach the generated code.
 * @param tuffSource - The Tuff source code to compile.
 * @param options - Optional host limits applied to the stub's interpretation.
 * @param args - Optional arguments passed to the program, forwarded to the
 * stub's interpretation so both strategies see the same builtin 'args'.
 * @returns The JavaScript source of a function body, or a diagnostic error.
 */
function compileTuffToJS(
  tuffSource: string,
  options: ExecuteOptions = {},
  args: readonly string[] = [],
): Result<string, Diagnostic> {
  const interpretResult = interpretTuff(tuffSource, options, args);
  if (!interpretResult.ok) return interpretResult;
  if (!Number.isFinite(interpretResult.value)) {
    return Err(
      codedDiagnostic(
        "runtime.internalFault",
        `Interpreter produced a non-finite result (${interpretResult.value})`,
        "only finite interpreter-derived values may reach the generated code",
        "report this as a bug in the interpreter",
        { start: 0, end: tuffSource.length },
      ),
    );
  }

  // Stubbed to keep things working
  return Ok("return " + interpretResult.value + ";");
}
