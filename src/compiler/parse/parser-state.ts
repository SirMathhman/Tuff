import type { IntTypeName, NumberLiteral } from "../ast.ts";
import { intRange } from "../kinds.ts";
import type { ParseResult, Token } from "../lexer.ts";
import { fail } from "../lexer.ts";

/**
 * The parser state: the position in the token list and the token
 * plumbing the productions read and advance through. The position stands
 * as a mutable field — a speculative production saves it, scans, and
 * restores it on failure — and the plumbing closes over the state, so
 * every production mutates the one position all of them read.
 */
export interface ParserState {
  pos: number;
  peek(): Token;
  next(): Token;
  atPunct(text: string): boolean;
  describe(token: Token): string;
  expectPunct(text: string): ParseResult<Token>;
  expectIdent(): ParseResult<Token>;
  expectStatementEnd(): ParseResult<Token>;
}

/**
 * Creates the parser state over a token list: the position starts at the
 * list's head, and the plumbing closes over the state it is wired into —
 * the self-reference defers to the first call, after the state stands.
 * @param tokens - the token list the productions parse
 * @returns the parser state
 */
export function createParserState(tokens: Token[]): ParserState {
  const state: ParserState = {
    pos: 0,
    peek(): Token {
      return tokens[state.pos] ?? { kind: "eof", text: "", offset: -1 };
    },
    next(): Token {
      const token = state.peek();
      state.pos++;
      return token;
    },
    atPunct(text: string): boolean {
      const token = state.peek();
      return token.kind === "punct" && token.text === text;
    },
    describe(token: Token): string {
      if (token.kind === "eof") return "end of program";
      return `'${token.text}'`;
    },
    expectPunct(text: string): ParseResult<Token> {
      const token = state.peek();
      if (!(token.kind === "punct" && token.text === text)) {
        return fail(
          `Expected '${text}' but found ${state.describe(token)} at offset ${token.offset}`
        );
      }
      return { isOk: true, value: state.next() };
    },
    expectIdent(): ParseResult<Token> {
      const token = state.peek();
      if (token.kind !== "ident") {
        return fail(
          `Expected a variable name but found ${state.describe(token)} at offset ${token.offset}`
        );
      }
      return { isOk: true, value: state.next() };
    },
    // A statement ends with ';'. The semicolon may be omitted when the
    // statement is the last in its block or program, or when it ends with a
    // closing brace — the same freedom block statements already have.
    expectStatementEnd(): ParseResult<Token> {
      if (state.atPunct(";")) {
        return { isOk: true, value: state.next() };
      }
      const token = state.peek();
      if (
        token.kind === "eof" ||
        token.kind === "punct" && token.text === "}"
      ) {
        return { isOk: true, value: token };
      }
      const previous = tokens[state.pos - 1];
      if (
        previous !== undefined &&
        previous.kind === "punct" &&
        previous.text === "}"
      ) {
        return { isOk: true, value: token };
      }
      return fail(
        `Expected ';' but found ${state.describe(token)} at offset ${token.offset}`
      );
    },
  };
  return state;
}

/**
 * A numeric literal token: an attached type suffix is validated against
 * its type's range and stripped — at runtime every number is plain, so
 * the suffix carries compile-time information only. Expression position
 * and pattern position share this reader, so a suffixed literal in a
 * case is the plain number it names.
 * @param state - the parser state, for the token read
 * @returns the parsed numeric literal, its suffix validated and stripped
 */
export function parseNumber(
  state: ParserState
): ParseResult<NumberLiteral> {
  const token = state.next();
  const literal = /^(\d+(?:\.\d+)?)([A-Za-z_][A-Za-z0-9_]*)?$/.exec(
    token.text
  );
  if (literal === null) {
    return fail(
      `Expected a numeric literal but found '${token.text}' at offset ${token.offset}`
    );
  }
  const text = literal[1] as string;
  const suffix = literal[2];
  if (suffix !== undefined) {
    const range = intRange(suffix);
    if (range === undefined) {
      return fail(
        `The numeric literal '${token.text}' has an unknown type suffix '${suffix}' at offset ${token.offset}`
      );
    }
    const value = Number(text);
    const [min, max] = range;
    if (!Number.isInteger(value) || value < min || value > max) {
      return fail(
        `The numeric literal '${token.text}' does not fit type ${suffix}: ${suffix} values are integers from ${min} to ${max} at offset ${token.offset}`
      );
    }
    return {
      isOk: true,
      value: { kind: "number", text: text, tag: suffix as IntTypeName },
    };
  }
  // A plain integer literal carries the generic Int tag; a float is
  // untagged until a float type exists.
  return {
    isOk: true,
    value: {
      kind: "number",
      text: text,
      tag: text.includes(".") ? undefined : "Int",
    },
  };
}
