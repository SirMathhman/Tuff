import { Err, Ok, type Result } from "./result.ts";
import {
  codedDiagnostic,
  diagnostic,
  type Diagnostic,
  type DiagnosticCode,
} from "./diagnostic/diagnostic.ts";
import { tokenize } from "./parser/lexer.ts";
import { parse } from "./parser/parser.ts";
import { typecheck } from "./checker/typecheck.ts";
import { borrowCheck } from "./checker/borrow.ts";
import { evaluateProgram } from "./evaluator/evaluator.ts";
import { createRuntime } from "./runtime/runtime.ts";
import { emitProgram } from "./emitter/emitter.ts";
import type { ProgramNode } from "./parser/ast.ts";
import type { CheckedProgram } from "./checker/core/ir.ts";

/** The placeholder program name that leads the builtin 'args' list. */
const PROGRAM_NAME = "program.exe";

/** The parsed program and its checked facts, the shared front end's output. */
interface FrontEnd {
  /** The parsed program, carrying the tail fact the emitter needs. */
  program: ProgramNode;
  /** The checked program, carrying the static facts the emitter folds. */
  checked: CheckedProgram;
}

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
 * Tokenizes, parses, type-checks, and borrow-checks a Tuff source string: the
 * front end both execution strategies share, carrying no execution inputs.
 * @param tuffSource - The Tuff source code to run through the front end.
 * @returns The parsed program and checked facts, or a diagnostic error.
 */
function runFrontEnd(tuffSource: string): Result<FrontEnd, Diagnostic> {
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
  const program = parse(tokens.value);
  if (!program.ok) return tag("syntax", program);
  const checked = typecheck(program.value);
  if (!checked.ok) return tag("type", checked);
  const borrows = borrowCheck(checked.value.graph);
  if (!borrows.ok) return tag("borrow", borrows);
  return Ok({ program: program.value, checked: checked.value });
}

/**
 * Tokenizes, parses, checks, evaluates, and compiles a Tuff source string,
 * requiring the interpreter and the compiler to agree on the result.
 * @param tuffSource - The Tuff source code to execute.
 * @param args - Optional arguments passed to the program.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
export function executeTuff(tuffSource: string, args: string[] = []): Result<number, Diagnostic> {
  try {
    const interpretResult = interpretTuff(tuffSource, args);
    if (!interpretResult.ok) return interpretResult;

    const compiledResult = compileAndExecute(tuffSource, args);
    if (!compiledResult.ok) return compiledResult;

    const interpreted = interpretResult.value;
    const compiled = compiledResult.value;
    // Two NaNs agree: NaN !== NaN would report a mismatch the strategies do
    // not have, and an overflowing float result is a legal value.
    if (interpreted !== compiled && !(Number.isNaN(interpreted) && Number.isNaN(compiled))) {
      return Err(
        codedDiagnostic(
          "runtime.compilerMismatch",
          `Interpreter and compiler disagree: interpreted as ${interpreted}, compiled as ${compiled}`,
          "the same program must produce the same result under both execution strategies",
          "report this as a bug in the compiler or interpreter",
          { start: 0, end: tuffSource.length },
        ),
      );
    }

    return interpretResult;
  } catch (error) {
    // The language sets no depth limit: a host stack exhaustion is a host
    // limit, reported as a diagnostic rather than thrown at the host.
    if (error instanceof RangeError) return Err(hostStackDiagnostic(tuffSource));
    return Err(unexpectedThrowDiagnostic(tuffSource, error));
  }
}

/**
 * Builds the diagnostic for a host stack exhaustion: the program's nesting or
 * recursion ran deeper than the host's JavaScript stack allows.
 * @param tuffSource - The Tuff source code that exhausted the stack.
 * @returns The diagnostic.
 */
function hostStackDiagnostic(tuffSource: string): Diagnostic {
  return codedDiagnostic(
    "runtime.hostStackExhausted",
    "Host stack exhausted",
    "the program's nesting or recursion is deeper than the host's JavaScript stack allows, and Tuff sets no depth limit of its own",
    "split the expression using 'let' bindings or make the recursion shallower, or run the program on a host with a larger stack",
    { start: 0, end: tuffSource.length },
  );
}

/**
 * Builds the diagnostic for a throw that escaped a stage that must only fail
 * as a Result: every failure is a diagnostic, so a raw throw is a fault.
 * @param tuffSource - The Tuff source code being run.
 * @param error - The thrown value.
 * @returns The diagnostic.
 */
function unexpectedThrowDiagnostic(tuffSource: string, error: unknown): Diagnostic {
  return codedDiagnostic(
    "runtime.internalFault",
    `Tuff threw while running: ${String(error)}`,
    "every stage fails as a Result carrying a diagnostic, so a raw throw escaped one",
    "report this as a bug in the compiler or interpreter",
    { start: 0, end: tuffSource.length },
  );
}

/**
 * Tokenizes, parses, checks, and evaluates a Tuff source string via the
 * interpreter, without compiling it.
 * @param tuffSource - The Tuff source code to execute.
 * @param args - Optional arguments passed to the program.
 * @returns The evaluation result containing either a numeric value or a diagnostic error.
 */
function interpretTuff(
  tuffSource: string,
  args: readonly string[] = [],
): Result<number, Diagnostic> {
  const front = runFrontEnd(tuffSource);
  if (!front.ok) return front;
  // The builtin list leads with the placeholder program name before the
  // passed arguments; the runtime seeds the builtin 'args' from this argv.
  const argv = [PROGRAM_NAME, ...args];
  return tag(
    "runtime",
    evaluateProgram(
      front.value.program,
      front.value.checked.folded,
      front.value.checked.functions,
      argv,
      front.value.checked.floatDivision,
      front.value.checked.lambdaCaptures,
    ),
  );
}

/**
 * Compiles a Tuff source string to the body of a JavaScript function taking
 * the runtime namespace '$rt' and the host 'process'. The compiler is pure: it knows nothing about
 * execution inputs — arguments and argv — all reach the generated code
 * through the namespace the execution boundary builds.
 * @param tuffSource - The Tuff source code to compile.
 * @returns The JavaScript function body, or a diagnostic error.
 */
export function compileTuffToJS(tuffSource: string): Result<string, Diagnostic> {
  try {
    const front = runFrontEnd(tuffSource);
    if (!front.ok) return front;
    return Ok(emitProgram(front.value.program, front.value.checked));
  } catch (error) {
    // The language sets no depth limit: a host stack exhaustion is a host
    // limit, reported as a diagnostic rather than thrown at the host.
    if (error instanceof RangeError) return Err(hostStackDiagnostic(tuffSource));
    return Err(unexpectedThrowDiagnostic(tuffSource, error));
  }
}

/**
 * Compiles a Tuff source string, builds the run-time namespace from the
 * execution inputs, and runs the generated function. The public boundary
 * never throws: a host stack exhaustion becomes a host-limit diagnostic, and
 * any other throw becomes an internal-fault diagnostic.
 * @param tuffSource - The Tuff source code to compile and execute.
 * @param args - Optional arguments passed to the program.
 * @returns The compiled program's result, or a diagnostic error.
 */
function compileAndExecute(tuffSource: string, args: string[] = []): Result<number, Diagnostic> {
  const compiledJS = compileTuffToJS(tuffSource);
  if (!compiledJS.ok) {
    return compiledJS;
  }

  const runtime = createRuntime([PROGRAM_NAME, ...args]);
  let value: unknown;
  try {
    const process = {
      exit(exitCode: number) {
        value = exitCode;
      },
    };

    new Function("$rt", "process", compiledJS.value)(runtime, process);
  } catch (error) {
    // Runaway recursion in the generated code exhausts the host's stack: a
    // host limit, not a compiler fault.
    if (error instanceof RangeError) {
      return Err(hostStackDiagnostic(tuffSource));
    }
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
  if (typeof value !== "number") {
    return Err(
      codedDiagnostic(
        "runtime.internalFault",
        `Compiled program returned ${typeof value}, not a number`,
        "the compiler must emit a program whose result is a number",
        "report this as a bug in the compiler",
        { start: 0, end: tuffSource.length },
      ),
    );
  }
  return Ok(value);
}
