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
  if (!generatedTSResult.isOk) return generatedTSResult;

  const generatedTS = generatedTSResult.value;
  const generatedJS = ts.transpile(generatedTS, {});

  let exitCode = 0;
  let process = {
    exit(code: number) {
      exitCode = code;
    },
  };

  try {
    new Function("process", "args", generatedJS)(process, [
      "temp.exe",
      process,
    ]);
    return ok(exitCode);
  } catch (e) {
    return err({
      message: e instanceof Error ? e.message : String(e),
      context: "executeTuff running the compiled program",
      purpose: "The compiled program threw instead of running to completion",
      fix: "Fix the Tuff source that generated this code so it no longer throws",
    });
  }
}
