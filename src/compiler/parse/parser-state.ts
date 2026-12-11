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