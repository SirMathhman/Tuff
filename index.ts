import * as ts from "typescript";

interface Error {
  kind: string;

  // What the error is
  message: string;

  // Where or what caused the error
  context: string;

  // Why its an error
  purpose: string;

  // How do we fix it?
  fix: string;
}

interface Ok<T> {
  isOk: true;
  value: T;
}

interface Err<X> {
  isOk: false;
  error: X;
}

type Result<T, X> = Ok<T> | Err<X>;

function compileTuffToTS(tuffSource: string): Result<string, Error> {
  // TODO: real Tuff compilation. For now a Tuff program is a single
  // expression that is already valid TypeScript, optionally wrapped in a
  // block (a block's value is its expression's value). The program's
  // value is its exit code, so compile it as a return statement.
  const program = tuffSource.trim();
  const body =
    program.startsWith("{") && program.endsWith("}")
      ? program.slice(1, -1).trim()
      : program;
  if (body === "") return ok("return 0");
  const generatedTS = `return (${body})`;
  const diagnostics = ts.transpileModule(generatedTS, {
    compilerOptions: {},
    reportDiagnostics: true,
  }).diagnostics;
  if (diagnostics !== undefined && diagnostics.length > 0) {
    return err({
      kind: "compile",
      message: `The compiled program failed to parse: ${diagnostics
        .map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")
        )
        .join("; ")}`,
      context: `compileTuffToTS compiling the Tuff program: ${tuffSource}`,
      purpose:
        "A Tuff program must be a single expression, optionally wrapped in a block; this program does not parse as one",
      fix: "Rewrite the Tuff program as a single expression",
    });
  }
  return ok(generatedTS);
}

function ok<T>(value: T): Result<T, Error> {
  return {
    isOk: true,
    value: value,
  };
}

function err(error: Error): Result<never, Error> {
  return {
    isOk: false,
    error: error,
  };
}

export function executeTuff(
  tuffSource: string,
  ...args: string[]
): Result<number, Error> {
  const generatedTSResult = compileTuffToTS(tuffSource);
  if (!generatedTSResult.isOk)
    return generatedTSResult;

  const generatedTS = generatedTSResult.value;
  const generatedJS = ts.transpile(generatedTS, {});

  let exitCode = 0;
  let process = {
    exit(code: number) {
      exitCode = code;
    },
  };

  try {
    const programValue = new Function("process", "args", generatedJS)(process, [
      "temp.exe",
      ...args,
    ]);
    return ok(typeof programValue === "number" ? programValue : exitCode);
  } catch (e) {
    return err({
      kind: "runtime",
      message: e instanceof Error ? e.message : String(e),
      context: "executeTuff running the compiled program",
      purpose: "The compiled program threw instead of running to completion",
      fix: "Fix the Tuff source that generated this code so it no longer throws",
    });
  }
}
