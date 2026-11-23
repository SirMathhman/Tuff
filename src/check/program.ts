import { type Expr, type FunctionDecl, type StructDecl } from "../ast.ts";
import { type Result, type TuffError, ok } from "../errors.ts";
import { type CheckRules, typeOf } from "./expressions.ts";
import { type Env } from "./env.ts";
import { checkDeclaration, checkStatements } from "./statements.ts";
import { type SType } from "../types.ts";

const RULES: CheckRules = { statements: checkStatements };

/**
 * Checks a whole program statically: every function body and the program's own body, including code that does not run. It also records the result type of every function, declared or inferred from the body.
 * @param structs - The struct declarations of the program.
 * @param functions - The function declarations, in source order.
 * @param body - The program's body.
 * @returns The result type of each function by name, or the first static error.
 */
export function checkProgram(structs: StructDecl[], functions: FunctionDecl[], body: Expr): Result<Map<string, SType>, TuffError> {
  const table = new Map(structs.map((decl) => [decl.name, decl] as const));
  const checked = functions.reduce<Result<Map<string, SType>, TuffError>>((acc, decl, index) => {
    if (!acc.ok) {
      return acc;
    }

    const result = checkFunction(decl, functions.slice(0, index), table, acc.value);

    return result.ok ? ok(new Map(acc.value).set(decl.name, result.value)) : result;
  }, ok(new Map<string, SType>()));

  if (!checked.ok) {
    return checked;
  }

  const program = typeOf(body, { frame: undefined, structs: table, functions, target: { kind: "none" }, returnTypes: checked.value }, RULES);

  return program.ok ? ok(checked.value) : program;
}

// A function body sees its parameters, the structs, and the functions declared before it, exactly as at run time.
function checkFunction(decl: FunctionDecl, visible: FunctionDecl[], structs: Map<string, StructDecl>, returnTypes: Map<string, SType>): Result<SType, TuffError> {
  const start: Env = { frame: undefined, structs, functions: visible, target: { kind: "none" }, returnTypes };

  return checkDeclaration(decl, start, RULES);
}
