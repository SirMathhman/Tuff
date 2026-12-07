import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { BASE_TYPE_NAMES, type BaseTypeName } from "../type-names.ts";
import type { TypePointerLevel } from "./ast.ts";
import { errorAtCurrent, isOperator, peek, type ParserState } from "./state.ts";

/** A parsed type name: pointer levels followed by a base name. */
export interface ParsedTypeName {
  /** The pointer levels written before the base name, outermost first. */
  pointers: TypePointerLevel[];
  /** The base type name. */
  name: BaseTypeName;
}

/**
 * Parses a type name written after 'is' or a declaration's ':': a chain of
 * '*' / '*mut' pointer levels, then a base name from the shared table.
 * @param state - The parser state.
 * @returns The pointer levels and base name, or a diagnostic error.
 */
export function parseTypeName(state: ParserState): Result<ParsedTypeName, Diagnostic> {
  const pointers: TypePointerLevel[] = [];
  while (isOperator(state, "*")) {
    state.pos++;
    let mutable = false;
    if (peek(state)?.kind === "mut") {
      mutable = true;
      state.pos++;
    }
    pointers.push({ mutable });
  }
  const token = peek(state);
  if (!token || token.kind !== "identifier" || !isTypeName(token.name)) {
    return Err(
      errorAtCurrent(
        state,
        "Expected a type name after 'is' or ':'",
        "only 'Bool', 'Int', suffixed integer widths like 'U8', and '*' / '*mut' pointer types are known",
        "write 'Bool', 'Int', 'U8', '*Int', or '*mut Int'",
      ),
    );
  }
  state.pos++;
  return Ok({ pointers, name: token.name as BaseTypeName });
}

/**
 * Checks whether a word is one of the known base type names.
 * @param name - The identifier text.
 * @returns True when the word names a base type.
 */
function isTypeName(name: string): boolean {
  return BASE_TYPE_NAMES.includes(name as BaseTypeName);
}
