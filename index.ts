import * as ts from "typescript";

interface Error {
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
  // TODO:
  return ok("0");
}

function ok<T>(value: T): Result<T, Error> {
  return {
    isOk: true,
    value: value,
  };
}

function executeTuff(
  tuffSource: string,
  ...args: string[]
): Result<number, Error> {
  const generatedTSResult = compileTuffToTS(tuffSource);
  if (!generatedTSResult.isOk) return generatedTSResult;

  const generatedTS = generatedTSResult.value;
  const generatedJS = ts.transpile(generatedTS, {});

  let exitCode = 0;
  let process = {
    exit(exitCode: number) {
      exitCode = exitCode;
    },
  };

  try {
    new Function("process", "args", generatedJS)(process, [
      "temp.exe",
      process,
    ]);
    return ok(exitCode);
  } catch (e) {
    // TODO;
    return err(?);
  }
}
