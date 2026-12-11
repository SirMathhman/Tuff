import type {
  CaseClause,
  Expression,
  MatchPattern,
  StructPatternField,
} from "../ast.ts";
import type { ParseResult } from "../lexer.ts";
import { fail } from "../lexer.ts";
import type { ParserState } from "./parser-state.ts";
import { parseNumber } from "./parser-state.ts";
import type { TypeParser } from "./parser-types.ts";

// The expression dispatcher, injected from the expression family: the
// match's scrutinee and every case body are expressions, and the
// dispatcher breaks the match ↔ expression cycle without an import —
// the injection discipline the block-statement parser set.
type ExpressionDispatcher = () => ParseResult<Expression>;

/**
 * The match family's productions, reached by the expression dispatcher
 * through the object the factory returns: the match expression is the
 * one the dispatcher reaches, and the case and pattern productions are
 * the family's own.
 */
export interface MatchParser {
  parseMatch(): ParseResult<Expression>;
}

/**
 * Creates the match family's productions over the parser state, the type
 * family, and the expression dispatcher injected: the match expression,
 * its cases, and its patterns. The family reads the position and the
 * token plumbing through the state, the struct-case atom and field
 * bindings through the type family, and the scrutinee and case bodies
 * through the injected dispatcher — the injection that breaks the match
 * ↔ expression cycle without an import, the discipline the
 * block-statement parser set.
 * @param state - the parser state: the position and the token plumbing
 * @param types - the type family's productions
 * @param parseExpression - the expression dispatcher, injected from the
 * expression family
 * @returns the match productions the expression dispatcher reaches
 */
export function createMatchParser(
  state: ParserState,
  types: TypeParser,
  parseExpression: ExpressionDispatcher
): MatchParser {
  const { peek, next, atPunct, describe, expectPunct } = state;

  // A match expression: match (scrutinee) { case pattern => body; ... }.
  // The keyword is an identifier token; at least one case is required,
  // and every case body is terminated with ';'.
  function parseMatch(): ParseResult<Expression> {
    next(); // "match"
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const scrutinee = parseExpression();
    if (!scrutinee.isOk) return scrutinee;
    const closeParen = expectPunct(")");
    if (!closeParen.isOk) return closeParen;
    const openBrace = expectPunct("{");
    if (!openBrace.isOk) return openBrace;
    const cases: CaseClause[] = [];
    const first = parseCase();
    if (!first.isOk) return first;
    cases.push(first.value);
    while (!atPunct("}")) {
      const clause = parseCase();
      if (!clause.isOk) return clause;
      cases.push(clause.value);
    }
    const closeBrace = expectPunct("}");
    if (!closeBrace.isOk) return closeBrace;
    return {
      isOk: true,
      value: { kind: "match", scrutinee: scrutinee.value, cases: cases },
    };
  }

  function parseCase(): ParseResult<CaseClause> {
    const token = peek();
    if (!(token.kind === "ident" && token.text === "case")) {
      return fail(
        `Expected 'case' but found ${describe(token)} at offset ${token.offset}`
      );
    }
    next(); // "case"
    const pattern = parsePattern();
    if (!pattern.isOk) return pattern;
    const arrow = expectPunct("=>");
    if (!arrow.isOk) return arrow;
    const body = parseExpression();
    if (!body.isOk) return body;
    const end = expectPunct(";");
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: { kind: "case", pattern: pattern.value, body: body.value },
    };
  }

  function parsePattern(): ParseResult<MatchPattern> {
    const token = peek();
    if (token.kind === "ident" && token.text === "_") {
      next();
      return { isOk: true, value: { kind: "wildcard" } };
    }
    if (token.kind === "number") {
      return parseNumber(state);
    }
    if (token.kind === "char") {
      next();
      if (token.text.length !== 1) {
        return fail(
          `Expected a single character inside the character literal at offset ${token.offset}, but found '${token.text}'`
        );
      }
      return { isOk: true, value: { kind: "character", char: token.text } };
    }
    if (token.kind === "string") {
      next();
      return { isOk: true, value: { kind: "string", text: token.text } };
    }
    if (
      token.kind === "ident" &&
      (token.text === "true" || token.text === "false")
    ) {
      next();
      return { isOk: true, value: { kind: "boolean", text: token.text } };
    }
    if (token.kind === "ident") {
      // The remaining identifiers stand a struct case: the struct name
      // — a qualified path and an optional type-argument list exactly
      // as an is-check's target carries them — and the optional field
      // bindings the case stands. A type name is no struct: a case's
      // brand decides by a declared struct, and Int or Str names none.
      const atom = types.parseTypeAtom();
      if (!atom.isOk) return atom;
      const target = atom.value;
      if (typeof target === "string" || target.kind !== "structType") {
        const named =
          typeof target === "string" ? `'${target}'` : describe(token);
        return fail(
          `The Tuff program's match case pattern names ${named}, which is no struct — a case's struct pattern decides by a declared struct's brand, so a type name stands no case; give the case a literal pattern, a _ case, or a struct the program declares`
        );
      }
      let fields: StructPatternField[] = [];
      if (atPunct("{")) {
        const parsedPattern = types.parseStructPattern("match case");
        if (!parsedPattern.isOk) return parsedPattern;
        fields = parsedPattern.value.fields;
      }
      return {
        isOk: true,
        value: { kind: "structCase", type: target, fields: fields },
      };
    }
    return fail(
      `Expected a literal pattern, '_', or a struct name but found ${describe(token)} at offset ${token.offset}`
    );
  }

  return { parseMatch };
}