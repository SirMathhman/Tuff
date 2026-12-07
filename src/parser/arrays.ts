import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit } from "../depth.ts";
import type { AstNode } from "./ast.ts";
import { errorAtCurrent, peek, spanFrom, tooDeepError, type ParserState } from "./state.ts";

/**
 * Wraps an expression in index nodes for each '[' index ']' chain written after it.
 * @param state - The parser state.
 * @param target - The expression being indexed.
 * @returns The indexed expression or a diagnostic error.
 */
export function parseIndexTail(state: ParserState, target: AstNode): Result<AstNode, Diagnostic> {
  let node = target;
  while (peek(state)?.kind === "leftBracket") {
    if (!depthEnter(state.budget)) return Err(tooDeepError(state));
    const first = state.pos;
    state.pos++;
    const index = state.dispatch.expression(state);
    if (!index.ok) {
      depthExit(state.budget);
      return index;
    }
    if (peek(state)?.kind !== "rightBracket") {
      depthExit(state.budget);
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
    depthExit(state.budget);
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
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  const first = state.pos;
  state.pos++; // consume '['
  if (peek(state)?.kind === "rightBracket") {
    depthExit(state.budget);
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
      depthExit(state.budget);
      return element;
    }
    elements.push(element.value);
    if (peek(state)?.kind !== "comma") break;
    state.pos++;
  }
  if (peek(state)?.kind !== "rightBracket") {
    depthExit(state.budget);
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
  depthExit(state.budget);
  return Ok({ kind: "arrayLiteral", elements, span: spanFrom(state, first) });
}
