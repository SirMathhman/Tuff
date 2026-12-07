import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { AstNode } from "./ast.ts";
import { errorAtCurrent, peek, spanFrom, type ParserState } from "./state.ts";

/**
 * Parses the remainder of a tuple literal: '(first, second, ...)'. The caller
 * parsed the first element and holds one unit of the shared nesting budget
 * open across the whole parenthesized group, so this tail parses the remaining
 * elements under that budget and a tuple cannot overflow the stack. At least
 * two elements are guaranteed: the caller only enters this tail on a ','.
 * @param state - The parser state, positioned at the ',' after the first element.
 * @param first - Index of the '(' token, for spans.
 * @param firstElement - The already-parsed first element.
 * @returns The parsed tuple literal or a diagnostic error.
 */
export function parseTupleLiteralTail(
  state: ParserState,
  first: number,
  firstElement: AstNode,
): Result<AstNode, Diagnostic> {
  const elements: AstNode[] = [firstElement];
  for (;;) {
    state.pos++; // consume the ',' the caller saw
    const element = state.dispatch.expression(state);
    if (!element.ok) return element;
    elements.push(element.value);
    if (peek(state)?.kind !== "comma") break;
  }
  if (peek(state)?.kind !== "rightParen") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or ')' in the tuple literal",
        "elements are separated by commas and a '(' is still open",
        "separate elements with ',', then close with ')'",
      ),
    );
  }
  state.pos++;
  return Ok({ kind: "tupleLiteral", elements, span: spanFrom(state, first) });
}
