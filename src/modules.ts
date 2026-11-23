import { type Expr, type FunctionDecl, type StructDecl } from "./ast.ts";
import { err, ok, type Result, type TuffError } from "./errors.ts";
import { tokenize } from "./lex/tokenizer.ts";
import { invalidAt, whereAt } from "./parse/parse-errors.ts";
import { parseExpr } from "./parse/expressions/parser.ts";
import { blockBody, moduleStatements } from "./parse/statements.ts";
import { parseStructs } from "./declarations/structs.ts";
import { parseFunctions } from "./declarations/functions.ts";
import { checkModule } from "./check/program.ts";
import { evaluate } from "./eval/evaluator.ts";
import { type RecordValue, type Scope, isRecord, typeName } from "./eval/values.ts";
import { typeMismatchAt } from "./error-builders.ts";
import { type RecordType, type SType } from "./types.ts";

/**
 * A module that has been checked and run: the record of its exported names, and that record's static type.
 */
export interface CompiledModule {
  /** The name the module is imported under. */
  name: string;
  /** The static type of the exported record. */
  type: RecordType;
  /** The exported record, holding only the names the module marks out. */
  value: RecordValue;
}

/**
 * The outermost scope of a program: its struct declarations, functions, and function result types.
 * @param structs - The struct declarations.
 * @param functions - The function declarations.
 * @param returnTypes - The result type of each function, by name.
 * @returns The outermost scope, with no bindings of its own.
 */
export function rootScope(structs: StructDecl[], functions: FunctionDecl[], returnTypes: Map<string, SType>): Scope {
  return {
    name: "",
    cell: { value: 0, moved: false },
    mutable: false,
    structs: new Map(structs.map((decl) => [decl.name, decl] as const)),
    functions,
    returnTypes,
  };
}

/**
 * Checks and runs one module, and keeps only the names it marks out.
 * @param name - The module name, which tags any error.
 * @param source - The module's source text.
 * @returns The compiled module, or the first error, tagged with the module name.
 */
export function compileModule(name: string, source: string): Result<CompiledModule, TuffError> {
  const compiled = compileSource(source);

  return compiled.ok
    ? ok({ ...compiled.value, name })
    : err({ ...compiled.error, where: { ...compiled.error.where, module: name } });
}

function compileSource(source: string): Result<CompiledModule, TuffError> {
  const tokens = tokenize(source);
  const declared = parseStructs(tokens);

  if (!declared.ok) {
    return declared;
  }

  const functions = parseFunctions(tokens, declared.value.next, parseExpr, blockBody);

  if (!functions.ok) {
    return functions;
  }

  const parsed = moduleStatements(tokens, functions.value.next, parseExpr);

  if (!parsed.ok) {
    return parsed;
  }

  if (parsed.value.next !== tokens.length) {
    return invalidAt(
      tokens,
      parsed.value.next,
      "'out', a let statement, or the end of the input",
      "Remove the extra token, or end the statement before it.",
    );
  }

  const { statements, exports } = parsed.value;
  const checked = checkModule(declared.value.structs, functions.value.functions, statements, exports);

  if (!checked.ok) {
    return checked;
  }

  // The module's value is the record of all its bindings; only the names it marks out are kept.
  const body: Expr = { kind: "block", statements, result: { kind: "this", where: whereAt(tokens, 0) } };
  const scope = rootScope(declared.value.structs, functions.value.functions, checked.value.returnTypes);
  const evaluated = evaluate(body, scope);

  if (!evaluated.ok) {
    return evaluated;
  }

  const bindings = evaluated.value;

  if (!isRecord(bindings)) {
    return typeMismatchAt(whereAt(tokens, 0), "a record", typeName(bindings));
  }

  const fields = new Map(exports.flatMap((field) => {
    const cell = bindings.fields.get(field);

    return cell === undefined ? [] : [[field, cell] as const];
  }));

  return ok({
    name: "",
    type: { kind: "record", struct: undefined, fields: checked.value.exports },
    value: { kind: "record", fields },
  });
}
