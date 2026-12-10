import * as ts from "typescript";

type ErrorKind = "compile" | "runtime" | "type";

interface Error {
  kind: ErrorKind;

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
  // block (a block's value is its final expression's value). The program's
  // value is its exit code, so compile it as a return statement.
  const program = tuffSource.trim();
  if (program === "") return ok("return 0");
  const sourceFile = ts.createSourceFile(
    "program.ts",
    program,
    ts.ScriptTarget.Latest,
    true
  );
  const statements = sourceFile.statements;
  // A single block statement takes its value from its contents.
  let body = statements;
  let inBlock = false;
  const first = statements.length === 1 ? statements[0] : undefined;
  if (first !== undefined && ts.isBlock(first)) {
    body = first.statements;
    inBlock = true;
    // An empty block has no value and exits 0.
    if (body.length === 0) return ok("return 0");
  }
  // Outside a block, the program must be a single expression statement.
  if (!inBlock && body.length !== 1) {
    return err(notASingleExpression(tuffSource));
  }
  // The program's value is its final statement when that is an expression;
  // inside a block, other statements may precede it.
  const last = body[body.length - 1];
  if (last === undefined || !ts.isExpressionStatement(last)) {
    return err(notASingleExpression(tuffSource));
  }
  const preamble = body
    .slice(0, body.length - 1)
    .map((statement) => statement.getText(sourceFile))
    .join("\n");
  const value = `return (${last.expression.getText(sourceFile)})`;
  const generatedTS = preamble === "" ? value : `${preamble}\n${value}`;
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
        "A Tuff program must compile to valid TypeScript; this program has syntax errors",
      fix: "Fix the Tuff program's syntax so it compiles",
    });
  }
  return ok(generatedTS);
}

function notASingleExpression(tuffSource: string): Error {
  return {
    kind: "compile",
    message: "The Tuff program is not a single expression",
    context: `compileTuffToTS compiling the Tuff program: ${tuffSource}`,
    purpose:
      "A Tuff program must be a single expression, optionally wrapped in a block (a block's value is its final expression's value); this program contains statements that do not form a single expression",
    fix: "Rewrite the Tuff program as a single expression, or as a block ending in an expression",
  };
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
    if (typeof programValue === "number" && Number.isInteger(programValue))
      return ok(programValue);
    // A program with no value exits with the code process.exit set.
    if (programValue === undefined) return ok(exitCode);
    const evaluated =
      typeof programValue === "number"
        ? String(programValue)
        : `a value of type ${typeof programValue}`;
    return err({
      kind: "type",
      message: `The Tuff program's value must be a finite integer, but it evaluated to ${evaluated}`,
      context: `executeTuff running the Tuff program: ${tuffSource}`,
      purpose:
        "A Tuff program's value is its exit code, so it must be a finite integer",
      fix: "Make the Tuff program evaluate to a finite integer",
    });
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
