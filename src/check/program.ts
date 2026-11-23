import { type Annotation, type Expr, type FunctionDecl, type Statement, type StructDecl } from "../ast.ts";
import { type ErrorWhere, type Result, type TuffError, ok } from "../errors.ts";
import { typeMismatchAt } from "../error-builders.ts";
import { type CheckRules, typeOf } from "./expressions.ts";
import { type Env, bind } from "./env.ts";
import { checkStatements } from "./statements.ts";
import { type SType, compatible, describeType, fromAnnotation, scalarType } from "../types.ts";

const RULES: CheckRules = { statements: checkStatements };

const VOID: SType = { kind: "void" };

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
  const returns = decl.returns === undefined ? undefined : decl.returns === "Void" ? VOID : scalarType(decl.returns);
  const start: Env = { frame: undefined, structs, functions: visible, target: { kind: "function", returns }, returnTypes };
  const env = decl.params.reduce<Env>((acc, param) => bind(acc, param.name, fromAnnotation(param.annotation, structs), false, true), start);
  const result = decl.body.kind === "block" ? blockResult(decl.body.statements, decl.body.result, env) : typeOf(decl.body, env, RULES);

  if (!result.ok) {
    return result;
  }

  const checked = checkResult(result.value, returns, { index: 0, text: decl.name });

  return checked.ok ? ok(returns ?? result.value) : checked;
}

function blockResult(statements: Statement[], result: Expr, env: Env): Result<SType, TuffError> {
  const inner = RULES.statements(statements, env);

  return inner.ok ? typeOf(result, inner.value, RULES) : inner;
}

// A declared result type must match the body's value; a Void result must be the Void value. An omitted type accepts any value except a record.
function checkResult(result: SType, returns: SType | undefined, location: ErrorWhere): Result<undefined, TuffError> {
  if (returns === undefined) {
    return result.kind === "record" ? typeMismatchAt(location, "a number, Bool, or Void result", describeType(result)) : ok(undefined);
  }

  if (result.kind === "unknown") {
    return ok(undefined);
  }

  if (returns.kind === "void") {
    return result.kind === "void" ? ok(undefined) : typeMismatchAt(location, "a Void", describeType(result));
  }

  return compatible(result, returns) ? ok(undefined) : typeMismatchAt(location, describeType(returns), describeType(result));
}
