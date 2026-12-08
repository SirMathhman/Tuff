import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { AstNode } from "./ast.ts";
import { errorAtCurrent, peek, spanFrom, type ParserState } from "./state.ts";

/**
 * Wraps an expression in index nodes for each '[' index ']' chain written after it.
 * @param state - The parser state.
 * @param target - The expression being indexed.
 * @returns The indexed expression or a diagnostic error.
 */
export function parseIndexTail(state: ParserState, target: AstNode): Result<AstNode, Diagnostic> {
  let node = target;
  while (peek(state)?.kind === "leftBracket") {
    const first = state.pos;
    state.pos++;
    const index = state.dispatch.expression(state);
    if (!index.ok) {
      return index;
    }
    if (peek(state)?.kind !== "rightBracket") {
      return Err(
        errorAtCurrent(
          state,
          "Expected ']' after the index",
          "an '[' index is still open",
          "add ']'",
        ),
      );
    }
    state.pos++;
    node = { kind: "index", target: node, index: index.value, span: spanFrom(state, first) };
  }
  return Ok(node);
}

/**
 * Parses an array literal: '[' expression ',' ... expression ']'. The element
 * list must hold at least one value, since a length counts elements.
 * @param state - The parser state, positioned at '['.
 * @returns The parsed array literal or a diagnostic error.
 */
export function parseArrayLiteral(state: ParserState): Result<AstNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume '['
  if (peek(state)?.kind === "rightBracket") {
    return Err(
      errorAtCurrent(
        state,
        "Expected an element inside '['",
        "an array literal holds at least one element, so an empty '[]' has no length",
        "write comma-separated elements, e.g. '[1, 2, 3]'",
      ),
    );
  }
  const elements: AstNode[] = [];
  for (;;) {
    const element = state.dispatch.expression(state);
    if (!element.ok) {
      return element;
    }
    elements.push(element.value);
    if (peek(state)?.kind !== "comma") break;
    state.pos++;
  }
  if (peek(state)?.kind !== "rightBracket") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or ']' in the array literal",
        "elements are separated by commas and a '[' is still open",
        "separate elements with ',', then close with ']'",
      ),
    );
  }
  state.pos++;
  return Ok({ kind: "arrayLiteral", elements, span: spanFrom(state, first) });
}
