import { Err, Ok, type Result } from "../result.ts";
import { codedDiagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import { BASE_TYPE_NAMES, type BaseTypeName } from "../type-names.ts";
import { depthEnter, depthExit } from "../depth.ts";
import type { ArrayShape, FunctionTypeAnnotation, TypePointerLevel } from "./ast.ts";
import {
  currentSpan,
  errorAtCurrent,
  isOperator,
  peek,
  tooDeepError,
  type ParserState,
} from "./state.ts";

/** A parsed type name: pointer levels followed by a base name, an array shape, a tuple, or a function type. */
export interface ParsedTypeName {
  /** The pointer levels written before the base name, outermost first. Empty for arrays, tuples, and function types. */
  pointers: TypePointerLevel[];
  /** The base type name or a declared struct name; for an array annotation, the element type name; empty for a tuple or function type. */
  name: string;
  /** The declared length when the name is an array shape '[name; length]'. */
  array?: ArrayShape;
  /** The element annotations when the name is a tuple '(T, U)'; at least two entries. */
  tuple?: ParsedTypeName[];
  /** The parameter and result annotations when the name is a function type '(T) => R'. */
  fn?: FunctionTypeAnnotation;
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
  // A parenthesized group is a function type when '=>' follows its closing
  // paren and a tuple otherwise; each element parses like this whole
  // annotation, so both nest and hold any element type.
  if (peek(state)?.kind === "leftParen") return parseParenName(state, allowStructNames);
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
 * Parses a parenthesized type group: an element list closed by ')', which is a
 * function type when '=>' follows — its elements are the parameters and the
 * type after '=>' the result — and a tuple otherwise. An empty group '()' can
 * only open a zero-parameter function type. Each element parses like a whole
 * annotation, so groups nest freely. One unit of the shared nesting budget is
 * held for the whole open paren, so a deeply nested group is rejected instead
 * of overflowing the stack in later stages. A trailing comma is rejected, since
 * a tuple counts its elements.
 * @param state - The parser state, positioned at '('.
 * @param allowStructNames - Whether an element name may be a declared struct name.
 * @returns The function or tuple annotation, or a diagnostic error.
 */
function parseParenName(
  state: ParserState,
  allowStructNames: boolean,
): Result<ParsedTypeName, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  state.pos++; // consume '('
  // An empty group can only be the parameter list of a zero-parameter type.
  if (peek(state)?.kind === "rightParen") {
    state.pos++;
    depthExit(state.budget);
    if (peek(state)?.kind !== "arrow") {
      return Err(
        errorAtCurrent(
          state,
          "Expected '=>' after '()'",
          "an empty type group holds no elements, and only a function type can write none",
          "write '() => ReturnType', or list at least two element types inside the parentheses",
        ),
      );
    }
    state.pos++;
    const ret = parseTypeName(state, allowStructNames);
    if (!ret.ok) return ret;
    return Ok({ pointers: [], name: "", fn: { params: [], ret: ret.value } });
  }
  const elements: ParsedTypeName[] = [];
  for (;;) {
    const element = parseTypeName(state, allowStructNames);
    if (!element.ok) {
      depthExit(state.budget);
      return element;
    }
    elements.push(element.value);
    if (peek(state)?.kind !== "comma") break;
    state.pos++;
  }
  if (peek(state)?.kind !== "rightParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or ')' in the type group",
        "elements are separated by commas and a '(' is still open",
        "separate elements with ',', then close with ')'",
      ),
    );
  }
  state.pos++;
  depthExit(state.budget);
  // '=>' after the closing paren makes the group a function type; the elements
  // are its parameters and the parsed type after '=>' its result.
  if (peek(state)?.kind === "arrow") {
    state.pos++;
    const ret = parseTypeName(state, allowStructNames);
    if (!ret.ok) return ret;
    return Ok({ pointers: [], name: "", fn: { params: elements, ret: ret.value } });
  }
  if (elements.length < 2) {
    return Err(
      errorAtCurrent(
        state,
        "Expected at least two elements in the tuple type",
        "a tuple holds at least two elements, so a one-element group is not a tuple",
        "write a second element, e.g. '(I32, Int)'",
      ),
    );
  }
  return Ok({ pointers: [], name: "", tuple: elements });
}

/**
 * Checks whether a word is one of the known base type names.
 * @param name - The identifier text.
 * @returns True when the word names a base type.
 */
function isTypeName(name: string): boolean {
  return BASE_TYPE_NAMES.includes(name as BaseTypeName);
}
