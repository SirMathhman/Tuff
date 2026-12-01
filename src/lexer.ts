import type { IntWidth } from "./ast.ts";
import type { TuffError } from "./errors.ts";
import type { Result } from "./result.ts";
import { isIntWidth } from "./ast.ts";

/**
 * A lexical token.
 *
 * @purpose The unit of source the parser consumes.
 */
export interface Token {
  type:
    | "INT"
    | "IDENT"
    | "LET"
    | "MUT"
    | "GLOBAL"
    | "FN"
    | "STRUCT"
    | "NAMESPACE"
    | "OBJECT"
    | "SCOPE"
    | "IF"
    | "ELSE"
    | "WHILE"
    | "MATCH"
    | "CASE"
    | "IS"
    | "WILDCARD"
    | "ARROW"
    | "TRUE"
    | "FALSE"
    | "PLUS"
    | "MINUS"
    | "MULTIPLY"
    | "DIVIDE"
    | "PLUS_EQ"
    | "MINUS_EQ"
    | "MULTIPLY_EQ"
    | "DIVIDE_EQ"
    | "LOGICAL_OR"
    | "LOGICAL_AND"
    | "PIPE"
    | "NOT"
    | "LT"
    | "LTE"
    | "GT"
    | "GTE"
    | "EQEQ"
    | "NEQ"
    | "EQ"
    | "COLON"
    | "SEMICOLON"
    | "LPAREN"
    | "RPAREN"
    | "LBRACE"
    | "RBRACE"
    | "LBRACKET"
    | "RBRACKET"
    | "COMMA"
    | "DOT"
    | "EOF";
  value?: string;
  /** A fixed-width integer suffix (`U8`, `I16`, ...) on an INT token. */
  width?: IntWidth;
  position: number;
}

/**
 * Reports whether a character may appear in an identifier.
 *
 * @param ch - The character to check.
 * @returns True when the character is a letter, digit, or underscore.
 * @purpose Defines the identifier syntax shared by the lexer's scanning loop.
 */
function isIdentifierChar(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_"
  );
}

/**
 * Scans Tuff source into a stream of tokens.
 *
 * @param source - The source text to lex.
 * @returns The token stream on success, or a lex diagnostic on the first invalid character.
 * @purpose Converts raw source text into the token stream the parser consumes.
 */
export function lex(source: string): Result<Token[], TuffError> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === "+") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "PLUS_EQ", position: i });
        i += 2;
      } else {
        tokens.push({ type: "PLUS", position: i });
        i += 1;
      }
    } else if (ch === "-") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "MINUS_EQ", position: i });
        i += 2;
      } else {
        tokens.push({ type: "MINUS", position: i });
        i += 1;
      }
    } else if (ch === "*") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "MULTIPLY_EQ", position: i });
        i += 2;
      } else {
        tokens.push({ type: "MULTIPLY", position: i });
        i += 1;
      }
    } else if (ch === "/") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "DIVIDE_EQ", position: i });
        i += 2;
      } else {
        tokens.push({ type: "DIVIDE", position: i });
        i += 1;
      }
    } else if (ch === "(") {
      tokens.push({ type: "LPAREN", position: i });
      i += 1;
    } else if (ch === ")") {
      tokens.push({ type: "RPAREN", position: i });
      i += 1;
    } else if (ch === "{") {
      tokens.push({ type: "LBRACE", position: i });
      i += 1;
    } else if (ch === "}") {
      tokens.push({ type: "RBRACE", position: i });
      i += 1;
    } else if (ch === "[") {
      tokens.push({ type: "LBRACKET", position: i });
      i += 1;
    } else if (ch === "]") {
      tokens.push({ type: "RBRACKET", position: i });
      i += 1;
    } else if (ch === ",") {
      tokens.push({ type: "COMMA", position: i });
      i += 1;
    } else if (ch === ".") {
      tokens.push({ type: "DOT", position: i });
      i += 1;
    } else if (ch === "|") {
      if (i + 1 < source.length && source[i + 1] === "|") {
        tokens.push({ type: "LOGICAL_OR", position: i });
        i += 2;
      } else {
        // A lone '|' is only legal inside a type list after 'is'; the parser
        // rejects it anywhere else, so the lexer stays context-free.
        tokens.push({ type: "PIPE", position: i });
        i += 1;
      }
    } else if (ch === "&") {
      if (i + 1 < source.length && source[i + 1] === "&") {
        tokens.push({ type: "LOGICAL_AND", position: i });
        i += 2;
      } else {
        return {
          ok: false,
          error: {
            kind: "lex",
            message: `unexpected character ${JSON.stringify(ch)}`,
            position: i,
            hint: "use '&&' for logical and, not a single '&'",
          },
        };
      }
    } else if (ch === "<") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "LTE", position: i });
        i += 2;
      } else {
        tokens.push({ type: "LT", position: i });
        i += 1;
      }
    } else if (ch === ">") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "GTE", position: i });
        i += 2;
      } else {
        tokens.push({ type: "GT", position: i });
        i += 1;
      }
    } else if (ch === "=") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "EQEQ", position: i });
        i += 2;
      } else if (i + 1 < source.length && source[i + 1] === ">") {
        tokens.push({ type: "ARROW", position: i });
        i += 2;
      } else {
        tokens.push({ type: "EQ", position: i });
        i += 1;
      }
    } else if (ch === "_") {
      if (i + 1 >= source.length || !isIdentifierChar(source.charAt(i + 1))) {
        tokens.push({ type: "WILDCARD", position: i });
        i += 1;
      } else {
        const start = i;
        while (i < source.length && isIdentifierChar(source.charAt(i))) {
          i += 1;
        }
        tokens.push({
          type: "IDENT",
          value: source.slice(start, i),
          position: start,
        });
      }
    } else if (ch === "!") {
      if (i + 1 < source.length && source[i + 1] === "=") {
        tokens.push({ type: "NEQ", position: i });
        i += 2;
      } else {
        tokens.push({ type: "NOT", position: i });
        i += 1;
      }
    } else if (ch === ";") {
      tokens.push({ type: "SEMICOLON", position: i });
      i += 1;
    } else if (ch === ":") {
      if (i + 1 < source.length && source[i + 1] === ":") {
        tokens.push({ type: "SCOPE", position: i });
        i += 2;
      } else {
        tokens.push({ type: "COLON", position: i });
        i += 1;
      }
    } else if (ch >= "0" && ch <= "9") {
      const start = i;
      while (
        i < source.length &&
        source.charAt(i) >= "0" &&
        source.charAt(i) <= "9"
      ) {
        i += 1;
      }
      const numberEnd = i;
      // A letter immediately after the digits names a fixed-width suffix
      // (`3U8`); any other following character leaves a plain integer.
      let width: IntWidth | undefined;
      const next = source.charAt(i);
      if ((next >= "a" && next <= "z") || (next >= "A" && next <= "Z")) {
        const wordStart = i;
        while (i < source.length && isIdentifierChar(source.charAt(i))) {
          i += 1;
        }
        const word = source.slice(wordStart, i);
        if (!isIntWidth(word)) {
          return {
            ok: false,
            error: {
              kind: "lex",
              message: `unknown integer width '${word}'`,
              position: wordStart,
              hint: "use one of U8, U16, U32, U64, I8, I16, I32, or I64",
            },
          };
        }
        width = word;
      }
      tokens.push({
        type: "INT",
        value: source.slice(start, numberEnd),
        width,
        position: start,
      });
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
    } else if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      const start = i;
      while (i < source.length && isIdentifierChar(source.charAt(i))) {
        i += 1;
      }
      const word = source.slice(start, i);
      const type =
        word === "let"
          ? "LET"
          : word === "mut"
            ? "MUT"
            : word === "global"
              ? "GLOBAL"
              : word === "fn"
              ? "FN"
              : word === "struct"
                ? "STRUCT"
                : word === "namespace"
                  ? "NAMESPACE"
                  : word === "object"
                    ? "OBJECT"
                    : word === "if"
                  ? "IF"
                  : word === "else"
                    ? "ELSE"
                    : word === "while"
                      ? "WHILE"
                      : word === "match"
                        ? "MATCH"
                        : word === "case"
                          ? "CASE"
                          : word === "is"
                            ? "IS"
                            : word === "true"
                              ? "TRUE"
                              : word === "false"
                                ? "FALSE"
                                : "IDENT";
      tokens.push({ type, value: word, position: start });
    } else {
      return {
        ok: false,
        error: {
          kind: "lex",
          message: `unexpected character ${JSON.stringify(ch)}`,
          position: i,
          hint: "use only digits, letters, + - * / = : ; , . [ ] ( ) { } and whitespace",
        },
      };
    }
  }
  tokens.push({ type: "EOF", position: source.length });
  return { ok: true, value: tokens };
}
