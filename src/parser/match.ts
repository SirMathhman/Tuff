import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { depthEnter, depthExit } from "../depth.ts";
import type { MatchArmNode, MatchNode, PatternNode } from "./ast.ts";
import {
  endOfInputError,
  errorAtCurrent,
  peek,
  spanFrom,
  tooDeepError,
  type ParserState,
} from "./state.ts";

/**
 * Parses a match pattern: a number or boolean literal, or the '_' wildcard.
 * @param state - The parser state.
 * @returns The parsed pattern or a diagnostic error.
 */
export function parsePattern(state: ParserState): Result<PatternNode, Diagnostic> {
  const token = peek(state);
  if (!token) return Err(endOfInputError(state));
  if (token.kind === "number") {
    state.pos++;
    return Ok({ kind: "literalPattern", value: token.value });
  }
  if (token.kind === "boolean") {
    state.pos++;
    return Ok({ kind: "literalPattern", value: token.value });
  }
  if (token.kind === "wildcard") {
    state.pos++;
    return Ok({ kind: "wildcardPattern" });
  }
  return Err(
    errorAtCurrent(
      state,
      "Invalid match pattern",
      "patterns are number literals, boolean literals, or '_'",
      "write a literal value or '_'",
    ),
  );
}

/**
 * Parses one match arm: 'case' pattern '=>' body ';'.
 * @param state - The parser state.
 * @returns The parsed arm or a diagnostic error.
 */
export function parseMatchArm(state: ParserState): Result<MatchArmNode, Diagnostic> {
  const first = state.pos;
  const caseToken = peek(state);
  if (!caseToken || caseToken.kind !== "case") {
    return Err(
      errorAtCurrent(
        state,
        "Expected 'case' in match arm",
        "each arm starts with 'case'",
        "write 'case pattern => value;'",
      ),
    );
  }
  state.pos++;

  const pattern = parsePattern(state);
  if (!pattern.ok) return pattern;

  const arrow = peek(state);
  if (!arrow || arrow.kind !== "arrow") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '=>' after match pattern",
        "an arm's pattern is followed by its value",
        "write '=> value'",
      ),
    );
  }
  state.pos++;

  const body = state.dispatch.expression(state);
  if (!body.ok) return body;

  const separator = peek(state);
  if (!separator || separator.kind !== "semicolon") {
    return Err(
      errorAtCurrent(
        state,
        "Expected ';' after match arm",
        "every match arm ends with ';'",
        "add ';' after the arm's value",
      ),
    );
  }
  state.pos++;

  return Ok({
    kind: "matchArm",
    pattern: pattern.value,
    body: body.value,
    span: spanFrom(state, first),
  });
}

/**
 * Parses a match expression: match (scrutinee) { arms }.
 * Each arm is 'case pattern => value;' and at least one arm is required.
 * @param state - The parser state.
 * @returns The parsed match node or a diagnostic error.
 */
export function parseMatch(state: ParserState): Result<MatchNode, Diagnostic> {
  if (!depthEnter(state.budget)) return Err(tooDeepError(state));
  const first = state.pos;
  state.pos++; // consume 'match'

  const openParen = peek(state);
  if (!openParen || openParen.kind !== "leftParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected '(' after 'match'",
        "the scrutinee is parenthesized",
        "write 'match (expression)'",
      ),
    );
  }
  state.pos++;

  const scrutinee = state.dispatch.expression(state);
  if (!scrutinee.ok) {
    depthExit(state.budget);
    return scrutinee;
  }

  const closeParen = peek(state);
  if (!closeParen || closeParen.kind !== "rightParen") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected ')' after match scrutinee",
        "the scrutinee's '(' is still open",
        "add ')'",
      ),
    );
  }
  state.pos++;

  const openBrace = peek(state);
  if (!openBrace || openBrace.kind !== "leftBrace") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(
        state,
        "Expected '{' after match scrutinee",
        "match arms are written in braces",
        "write '{ case ... => ...; }'",
      ),
    );
  }
  state.pos++;

  const arms: MatchArmNode[] = [];
  while (peek(state)?.kind === "case") {
    const arm = parseMatchArm(state);
    if (!arm.ok) {
      depthExit(state.budget);
      return arm;
    }
    arms.push(arm.value);
  }

  const closeBrace = peek(state);
  if (!closeBrace || closeBrace.kind !== "rightBrace") {
    depthExit(state.budget);
    return Err(
      errorAtCurrent(state, "Expected '}' to close the match", "a '{' is still open", "add '}'"),
    );
  }
  state.pos++;
  depthExit(state.budget);

  if (arms.length === 0) {
    return Err(
      errorAtCurrent(
        state,
        "Match has no arms",
        "a match needs at least one 'case'",
        "add a 'case' arm, often ending in '_ => ...'",
      ),
    );
  }

  return Ok({ kind: "match", scrutinee: scrutinee.value, arms, span: spanFrom(state, first) });
}
