import { type Expr, type FunctionDecl, type Statement, type StructDecl } from "../ast.ts";
import { type Result, type TuffError, ok } from "../errors.ts";
import { type CheckRules, typeOf } from "./expressions.ts";
import { type Env, bind, visibleFrames } from "./env.ts";
import { checkDeclaration, checkStatements } from "./statements.ts";
import { type RecordType, type SType } from "../types.ts";

const RULES: CheckRules = { statements: checkStatements, nested: checkStatements };

// The result type of every function, each checked with the functions declared before it.
function checkFunctions(table: Map<string, StructDecl>, functions: FunctionDecl[]): Result<Map<string, SType>, TuffError> {
  return functions.reduce<Result<Map<string, SType>, TuffError>>((acc, decl, index) => {
    if (!acc.ok) {
      return acc;
    }

    const result = checkFunction(decl, functions.slice(0, index), table, acc.value);

    return result.ok ? ok(new Map(acc.value).set(decl.name, result.value)) : result;
  }, ok(new Map<string, SType>()));
}

/**
 * Checks a whole program statically: every function body and the program's own body, including code that does not run. It also records the result type of every function, declared or inferred from the body.
 * @param structs - The struct declarations of the program.
 * @param functions - The function declarations, in source order.
 * @param body - The program's body.
 * @param modules - The static record type of each module the program may name, keyed by module name.
 * @returns The result type of each function by name, or the first static error.
 */
export function checkProgram(structs: StructDecl[], functions: FunctionDecl[], body: Expr, modules: Map<string, RecordType> = new Map()): Result<Map<string, SType>, TuffError> {
  const declared = checkDeclarations(structs, functions);

  if (!declared.ok) {
    return declared;
  }

  const start = [...modules].reduce((env, [name, type]) => bind(env, name, type, false, false), declared.value);
  // The program's own statements are not nested: a plain-number binding assigned at the top level keeps its narrowed type.
  const program = body.kind === "block" ? programBlock(body.statements, body.result, start) : typeOf(body, start, RULES);

  return program.ok ? ok(declared.value.returnTypes) : program;
}

// The environment of the declarations: the structs, the functions, and each function's result type.
function checkDeclarations(structs: StructDecl[], functions: FunctionDecl[]): Result<Env, TuffError> {
  const table = new Map(structs.map((decl) => [decl.name, decl] as const));
  const checked = checkFunctions(table, functions);

  return checked.ok
    ? ok({ frame: undefined, structs: table, functions, target: { kind: "none" }, returnTypes: checked.value })
    : checked;
}

/**
 * The static results of checking a module.
 */
export interface ModuleCheck {
  /** The result type of each function by name. */
  returnTypes: Map<string, SType>;
  /** The static type of each exported name. */
  exports: Map<string, SType>;
}

/**
 * Checks a module statically and gives the static type of each name it exports.
 * @param structs - The struct declarations of the module.
 * @param functions - The function declarations of the module, in source order.
 * @param statements - The module's top-level statements.
 * @param exported - The names the module exports, in source order.
 * @returns The result type of each function by name, and the type of each exported name, or the first static error.
 */
export function checkModule(
  structs: StructDecl[],
  functions: FunctionDecl[],
  statements: Statement[],
  exported: string[],
): Result<ModuleCheck, TuffError> {
  const declared = checkDeclarations(structs, functions);

  if (!declared.ok) {
    return declared;
  }

  const inner = checkStatements(statements, declared.value);

  if (!inner.ok) {
    return inner;
  }

  const frames = visibleFrames(inner.value);
  const exports = new Map(exported.flatMap((name) => {
    const frame = frames.find((candidate) => candidate.name === name);

    return frame === undefined ? [] : [[name, frame.type] as const];
  }));

  return ok({ returnTypes: declared.value.returnTypes, exports });
}

// A function body sees its parameters, the structs, and the functions declared before it, exactly as at run time.
function checkFunction(decl: FunctionDecl, visible: FunctionDecl[], structs: Map<string, StructDecl>, returnTypes: Map<string, SType>): Result<SType, TuffError> {
  const start: Env = { frame: undefined, structs, functions: visible, target: { kind: "none" }, returnTypes };

  return checkDeclaration(decl, start, RULES);
}

function programBlock(statements: Statement[], result: Expr, env: Env): Result<SType, TuffError> {
  const inner = checkStatements(statements, env);

  return inner.ok ? typeOf(result, inner.value, RULES) : inner;
}
