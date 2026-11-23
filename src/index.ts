import {
  err,
  ok,
  type Result,
  type TuffError,
} from "./errors.ts";
import { type Token, tokenize } from "./lex/tokenizer.ts";
import { invalidAt, whereAt } from "./parse/parse-errors.ts";
import { parseExpr } from "./parse/expressions/parser.ts";
import { blockBody } from "./parse/statements.ts";
import { evaluate } from "./eval/evaluator.ts";
import { isFunction, isInteger, isRecord, isVoid, type Scope, type Value } from "./eval/values.ts";
import { parseStructs } from "./declarations/structs.ts";
import { parseFunctions } from "./declarations/functions.ts";
import { checkProgram } from "./check/program.ts";
import { programResultTooLargeAt, typeMismatchAt, undefinedModuleAt } from "./error-builders.ts";
import { type CompiledModule, compileModule, rootScope } from "./modules.ts";

export { describeError } from "./errors.ts";
export type {
  Ok,
  Err,
  Result,
  ErrorWhere,
  TuffError,
  TuffErrorDetails,
  InvalidTerm,
  TermTooLarge,
  ResultTooLarge,
  NestingTooDeep,
  UndefinedName,
  ImmutableAssignment,
  TypeMismatch,
  UndefinedModule,
} from "./errors.ts";

/**
 * Interprets the entry module of a set of Tuff module sources and returns its numeric value.
 * @param entry - The key of the module to run.
 * @param sources - The source text of each module, keyed by module name.
 * @returns The entry module's result, or a structured error if the entry is missing or the module fails.
 */
export function interpretTuffModules(
  entry: string,
  sources: Record<string, string>,
): Result<number, TuffError> {
  const source = Object.hasOwn(sources, entry) ? sources[entry] : undefined;

  if (source === undefined) {
    return undefinedModuleAt(entry);
  }

  const compiled = Object.entries(sources)
    .filter(([name]) => name !== entry)
    .map(([name, text]) => compileModule(name, text));
  const failure = compiled.find((module) => !module.ok);

  if (failure !== undefined && !failure.ok) {
    return failure;
  }

  const result = interpretProgram(source, compiled.flatMap((module) => (module.ok ? [module.value] : [])));

  if (result.ok) {
    return result;
  }

  return err({ ...result.error, where: { ...result.error.where, module: entry } });
}

/**
 * Interprets Tuff source text and returns its numeric value.
 * @param tuffSource - The Tuff program text.
 * @returns The computed value, or a structured error describing the first problem.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  return interpretProgram(tuffSource, []);
}

// Runs a program in which each module's exported record is a visible name.
function interpretProgram(tuffSource: string, modules: CompiledModule[]): Result<number, TuffError> {
  const tokens = tokenize(tuffSource);
  const declared = parseStructs(tokens);

  if (!declared.ok) {
    return declared;
  }

  const functions = parseFunctions(tokens, declared.value.next, parseExpr, blockBody);

  if (!functions.ok) {
    return functions;
  }

  const parsed = blockBody(tokens, functions.value.next, 0, parseExpr);

  if (!parsed.ok) {
    return parsed;
  }

  if (parsed.value.next !== tokens.length) {
    return invalidAt(
      tokens,
      parsed.value.next,
      "'+', '-', '*', a closing ')' or '}', or the end of the input",
      "Remove the extra token, or add an operator before it.",
    );
  }

  const checked = checkProgram(
    declared.value.structs,
    functions.value.functions,
    parsed.value.value,
    new Map(modules.map((mod) => [mod.name, mod.type] as const)),
  );

  if (!checked.ok) {
    return checked;
  }

  // Each module is a binding in front of the outermost scope, so a name in the program finds it before the root.
  const scope = modules.reduce<Scope>(
    (parent, mod) => ({ name: mod.name, cell: { value: mod.value, moved: false }, mutable: false, parent }),
    rootScope(declared.value.structs, functions.value.functions, checked.value),
  );
  const result = evaluate(parsed.value.value, scope);

  if (!result.ok) {
    return result;
  }

  return programResult(result.value, tokens);
}

function programResult(value: Value, tokens: Token[]): Result<number, TuffError> {
  if (typeof value === "boolean") {
    return ok(value ? 1 : 0);
  }

  if (typeof value === "string") {
    return ok(value.codePointAt(0) ?? 0);
  }

  if (typeof value === "number") {
    return ok(value);
  }

  if (isInteger(value)) {
    const digits = value.value;
    const safe = BigInt(Number.MAX_SAFE_INTEGER);

    return digits >= -safe && digits <= safe
      ? ok(Number(digits))
      : programResultTooLargeAt(whereAt(tokens, 0), digits);
  }

  if (isVoid(value)) {
    return ok(0);
  }

  const found = Array.isArray(value)
    ? "an array"
    : isRecord(value)
      ? "a record"
      : isFunction(value)
        ? "a function"
        : "a reference";

  return typeMismatchAt(
    whereAt(tokens, 0),
    "a number, boolean, or string",
    found,
  );
}

// TODO: simple repl with interpretTuff
