import { type FunctionDecl, type StructDecl } from "../ast.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import { type Token } from "../lex/tokenizer.ts";
import { parseStructs } from "../declarations/structs.ts";
import { parseFunctions } from "../declarations/functions.ts";
import { parseExpr } from "./expressions/parser.ts";
import { blockBody } from "./statements.ts";

/**
 * The struct and function declarations at the start of a program or module.
 */
export interface Declarations {
  /** The struct declarations, in source order. */
  structs: StructDecl[];
  /** The function declarations, in source order. */
  functions: FunctionDecl[];
  /** The index of the first token after the declarations. */
  next: number;
}

/**
 * Parses the struct and function declarations that start a program or module. The statements after them are parsed by the caller.
 * @param tokens - The token list of the source.
 * @returns The declarations and the index after them, or the first error.
 */
export function parseDeclarations(tokens: Token[]): Result<Declarations, TuffError> {
  const declared = parseStructs(tokens);

  if (!declared.ok) {
    return declared;
  }

  const functions = parseFunctions(tokens, declared.value.next, parseExpr, blockBody);

  if (!functions.ok) {
    return functions;
  }

  return ok({
    structs: declared.value.structs,
    functions: functions.value.functions,
    next: functions.value.next,
  });
}
