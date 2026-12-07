import { Err, Ok, type Result } from "../result.ts";
import { codedDiagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { BASE_TYPE_NAMES, type BaseTypeName } from "../type-names.ts";
import { depthEnter, depthExit } from "../depth.ts";
import type { TypePointerLevel } from "./ast.ts";
import { currentSpan, isOperator, peek, tooDeepError, type ParserState } from "./state.ts";

/** A parsed type name: pointer levels followed by a base name. */
export interface ParsedTypeName {
  /** The pointer levels written before the base name, outermost first. */
  pointers: TypePointerLevel[];
  /** The base type name. */
  name: BaseTypeName;
}

/**
 * Parses a type name written after 'is' or a declaration's ':': a chain of
 * '*' / '*mut' pointer levels, then a base name from the shared table. Each
 * pointer level holds one unit of the shared nesting budget for as long as the
 * chain is open, so an unbounded run of '*' is rejected instead of overflowing
 * the stack in later stages.
 * @param state - The parser state.
 * @returns The pointer levels and base name, or a diagnostic error.
 */
export function parseTypeName(state: ParserState): Result<ParsedTypeName, Diagnostic> {
  const pointers: TypePointerLevel[] = [];
  // Budget units held open, one per parsed level, released on every exit path.
  let opened = 0;
  const releaseBudget = (): void => {
    for (let i = 0; i < opened; i++) depthExit(state.budget);
  };
  while (isOperator(state, "*")) {
    if (!depthEnter(state.budget)) {
      releaseBudget();
      return Err(tooDeepError(state));
    }
    opened++;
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
    releaseBudget();
    return Err(
      codedDiagnostic(
        "syntax.typeNameExpected",
        "Expected a type name after 'is' or ':'",
        "only 'Bool', 'Int', suffixed integer widths like 'U8', and '*' / '*mut' pointer types are known",
        "write 'Bool', 'Int', 'U8', '*Int', or '*mut Int'",
        currentSpan(state),
      ),
    );
  }
  state.pos++;
  releaseBudget();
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
