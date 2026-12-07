import { Err, Ok, type Result } from "../result.ts";
import { codedDiagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { BASE_TYPE_NAMES, type BaseTypeName } from "../type-names.ts";
import { depthEnter, depthExit } from "../depth.ts";
import type { ArrayShape, TypePointerLevel } from "./ast.ts";
import {
  currentSpan,
  errorAtCurrent,
  isOperator,
  peek,
  tooDeepError,
  type ParserState,
} from "./state.ts";

/** A parsed type name: pointer levels followed by a base name, or an array shape. */
export interface ParsedTypeName {
  /** The pointer levels written before the base name, outermost first. Empty for arrays. */
  pointers: TypePointerLevel[];
  /** The base type name or a declared struct name; for an array annotation, the element type name. */
  name: string;
  /** The declared length when the name is an array shape '[name; length]'. */
  array?: ArrayShape;
}

/**
 * Parses a type name written after 'is' or a declaration's ':': a chain of
 * '*' / '*mut' pointer levels, then a base name from the shared table. Each
 * pointer level holds one unit of the shared nesting budget for as long as the
 * chain is open, so an unbounded run of '*' is rejected instead of overflowing
 * the stack in later stages. When allowStructNames is set, a bare name may also
 * be a struct declared anywhere in the program; pointer levels and array
 * elements still require a base name.
 * @param state - The parser state.
 * @param allowStructNames - Whether a bare name may be a declared struct name.
 * @returns The pointer levels and type name, or a diagnostic error.
 */
export function parseTypeName(
  state: ParserState,
  allowStructNames = false,
): Result<ParsedTypeName, Diagnostic> {
  // An array annotation stands alone: it parses as one flat shape, never
  // wrapped in pointer levels and never nested inside another array.
  if (peek(state)?.kind === "leftBracket") return parseArrayName(state);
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
  if (peek(state)?.kind === "leftBracket") {
    releaseBudget();
    return Err(
      errorAtCurrent(
        state,
        "References to arrays are not supported",
        "an array annotation stands alone, so no pointer level may precede it",
        "declare the array without a reference, e.g. '[I32; 3]'",
      ),
    );
  }
  const token = peek(state);
  const known =
    token?.kind === "identifier" &&
    (isTypeName(token.name) ||
      (allowStructNames && pointers.length === 0 && state.structNames.has(token.name)));
  if (!token || token.kind !== "identifier" || !known) {
    releaseBudget();
    return Err(
      codedDiagnostic(
        "syntax.typeNameExpected",
        "Expected a type name after 'is' or ':'",
        "only 'Bool', 'Int', suffixed integer widths like 'U8', '*' / '*mut' pointer types, and struct names declared in the program are known",
        "write 'Bool', 'Int', 'U8', '*Int', or '*mut Int'",
        currentSpan(state),
      ),
    );
  }
  state.pos++;
  releaseBudget();
  return Ok({ pointers, name: token.name });
}

/**
 * Parses an array type name: '[' element-name ';' length ']', where the name
 * is the element's base type and the length counts its elements. The shape is
 * flat — a scalar element and a positive literal length — so it parses in one
 * pass with no recursion and no budget unit.
 * @param state - The parser state, positioned at '['.
 * @returns The array annotation, or a diagnostic error.
 */
function parseArrayName(state: ParserState): Result<ParsedTypeName, Diagnostic> {
  state.pos++; // consume '['
  const token = peek(state);
  if (!token || token.kind !== "identifier" || !isTypeName(token.name)) {
    return Err(
      codedDiagnostic(
        "syntax.typeNameExpected",
        "Expected an element type inside '['",
        "array elements must be scalar type names; arrays cannot nest inside one another",
        "write a scalar element type, e.g. '[I32; 3]'",
        currentSpan(state),
      ),
    );
  }
  state.pos++;
  const name = token.name as BaseTypeName;
  const separator = peek(state);
  if (!separator || separator.kind !== "semicolon") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ';' between an array's element type and its length",
        "an array annotation reads '[element; length]'",
        "write '; ' followed by the element count",
      ),
    );
  }
  state.pos++;
  const lengthToken = peek(state);
  if (
    !lengthToken ||
    lengthToken.kind !== "number" ||
    lengthToken.suffix !== undefined ||
    !Number.isSafeInteger(lengthToken.value) ||
    lengthToken.value < 1
  ) {
    return Err(
      errorAtCurrent(
        state,
        "Expected a positive integer as the array length",
        "a length counts whole elements, so it must be written directly, without a suffix, as a number of at least 1",
        "write the count itself, e.g. '[I32; 3]'",
      ),
    );
  }
  state.pos++;
  if (peek(state)?.kind !== "rightBracket") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ']' to close the array type",
        "a '[' is still open",
        "add ']'",
      ),
    );
  }
  state.pos++;
  return Ok({ pointers: [], name, array: { length: lengthToken.value } });
}

/**
 * Checks whether a word is one of the known base type names.
 * @param name - The identifier text.
 * @returns True when the word names a base type.
 */
function isTypeName(name: string): boolean {
  return BASE_TYPE_NAMES.includes(name as BaseTypeName);
}
