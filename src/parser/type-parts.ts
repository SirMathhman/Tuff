import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { INTEGER_RANGES, isIntegerTypeName } from "../type-names.ts";
import type { AstNode, ComparisonOperator, TypePointerLevel } from "./ast.ts";
import { errorAtCurrent, isOperator, peek, spanFrom, type ParserState } from "./state.ts";
import type { ParsedTypeName } from "./typename.ts";

/**
 * Parses 'max<T>()' or 'min<T>()' once the name is consumed, as the literal
 * limit of the width. Anything not spelled exactly so is left unconsumed.
 * @param state - The parser state.
 * @param name - The consumed identifier's name.
 * @param first - The index of the identifier token, for spans.
 * @returns The limit literal, or undefined.
 */
export function parseWidthLimit(
  state: ParserState,
  name: string,
  first: number,
): AstNode | undefined {
  if (name !== "max" && name !== "min") return undefined;
  const [open, width, close, left, right] = state.tokens.slice(state.pos, state.pos + 5);
  if (open?.kind !== "operator" || open.operator !== "<") return undefined;
  if (width?.kind !== "identifier" || !isIntegerTypeName(width.name)) return undefined;
  if (close?.kind !== "operator" || close.operator !== ">") return undefined;
  if (left?.kind !== "leftParen" || right?.kind !== "rightParen") return undefined;
  state.pos += 5;
  const [min, max] = INTEGER_RANGES[width.name];
  const value = name === "max" ? max : min;
  return { kind: "literal", value, suffix: width.name, span: spanFrom(state, first) };
}

/** The comparisons a condition after a type may write. */
const COMPARISONS: readonly string[] = ["==", "!=", "<", "<=", ">", ">="];

/**
 * Tests whether an operator compares.
 * @param operator - The operator's text.
 * @returns True for a comparison operator.
 */
function isComparison(operator: string): operator is ComparisonOperator {
  return COMPARISONS.includes(operator);
}

/**
 * Parses the constant a condition compares against: an integer, optionally
 * negated, or 'max<T>()' / 'min<T>()'.
 * @param state - The parser state.
 * @returns The value, or a diagnostic.
 */
function parseBound(state: ParserState): Result<number, Diagnostic> {
  const negated = isOperator(state, "-");
  if (negated) state.pos++;
  const token = peek(state);
  let value: number | undefined;
  if (token?.kind === "number") {
    state.pos++;
    value = token.value;
  } else if (token?.kind === "identifier") {
    state.pos++;
    const limit = parseWidthLimit(state, token.name, state.pos - 1);
    if (limit?.kind === "literal") value = limit.value;
    else state.pos--;
  }
  if (value !== undefined) return Ok(negated ? -value : value);
  return Err(
    errorAtCurrent(
      state,
      "Expected a constant after the comparison in a type",
      "a condition on a type compares against a value known while compiling",
      "write an integer, or 'max<I32>()' / 'min<I32>()'",
    ),
  );
}

/**
 * Parses the optional condition after a base type name, which binds to that
 * name: '*I32 != 0' points at a nonzero I32. A type written after 'is' takes
 * none, because the comparison there belongs to the expression.
 * @param state - The parser state, positioned just after the name.
 * @param type - The annotation parsed so far.
 * @returns The annotation carrying its condition, or a diagnostic.
 */
export function parseCondition(
  state: ParserState,
  type: ParsedTypeName,
): Result<ParsedTypeName, Diagnostic> {
  const token = peek(state);
  if (state.testingType || token?.kind !== "operator" || !isComparison(token.operator)) {
    return Ok(type);
  }
  const first = state.pos;
  state.pos++;
  const value = parseBound(state);
  if (!value.ok) return value;
  const refinement = { operator: token.operator, value: value.value, span: spanFrom(state, first) };
  return Ok({ ...type, refinements: [refinement] });
}

/**
 * Parses a suffixed integer literal written in a type position as a literal
 * type: '100U8' is the width 'U8' whose every value equals 100. Only an integer
 * width carries a literal type; a float-form or unsuffixed number names no type
 * and leaves its token for the base-name parser. An 'is' test keeps the literal
 * explicit, so the value proof reads it directly; an annotation desugars it to
 * the refined width 'U8 == 100' that the condition machinery already proves.
 * @param state - The parser state, positioned at the token.
 * @param pointers - The pointer levels already parsed, outermost first.
 * @returns The literal type, or undefined when the token is not one.
 */
export function parseLiteralTypeName(
  state: ParserState,
  pointers: TypePointerLevel[],
): Result<ParsedTypeName, Diagnostic> | undefined {
  const token = peek(state);
  if (
    token?.kind !== "number" ||
    token.isFloat === true ||
    token.suffix === undefined ||
    !isIntegerTypeName(token.suffix)
  ) {
    return undefined;
  }
  state.pos++;
  const span = { start: token.start, end: token.end };
  if (state.testingType) {
    return Ok({ pointers, name: token.suffix, literalType: { value: token.value, span } });
  }
  return Ok({
    pointers,
    name: token.suffix,
    refinements: [{ operator: "==", value: token.value, span }],
  });
}
