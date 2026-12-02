import type { ProjectError } from "../shared/errors";
import { err, ok, type Result } from "../shared/result";

const KEYWORDS = ["let", "mut", "true", "false", "if", "else", "loop", "break", "while", "match", "case", "fn", "struct", "this"];

// The single source of the symbol tokens. Longer symbols come first so that '==' is not read as '='.
const SYMBOLS = ["&&", "||", "<=", ">=", "==", "!=", "=>", "=", ";", ",", ":", ".", "(", ")", "{", "}", "[", "]", "+", "-", "*", "/", "%", "&", "!", "<", ">"];

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

// An integer may carry a suffix such as 'U8' or 'I64', attached with no space; the suffix is part of its token.
const tokenPattern = new RegExp(`\\s*(\\d+(?:U8|U16|U32|U64|I8|I16|I32|I64)|\\d+|[A-Za-z_]\\w*|${SYMBOLS.map(escapeRegex).join("|")})`, "y");

export const isIdentifier = (token: string): boolean => /^[A-Za-z_]\w*$/.test(token) && !KEYWORDS.includes(token);

// Shown in messages in place of a token that is missing from the source.
export const describeToken = (token: string | undefined): string =>
  token === undefined ? "end of source" : JSON.stringify(token);

const quoted = (tokens: readonly string[]): string => tokens.map((token) => `'${token}'`).join(", ");

// Splits the source into tokens; any other character is a failure.
// The longest source accepted, so that tokenizing and parsing cost stays bounded.
export const MAX_SOURCE_LENGTH = 100000;

export function tokenize(source: string): Result<string[], ProjectError> {
  if (source.length > MAX_SOURCE_LENGTH) {
    return err({
      code: "limit",
      what: `source has ${source.length} characters, more than the limit of ${MAX_SOURCE_LENGTH}`,
      where: "tokenize.ts: tokenize",
      why: "Every stage works through the whole source, so an unbounded source would cost unbounded time before any other limit applies.",
      how: `Shorten the source to ${MAX_SOURCE_LENGTH} characters or fewer.`,
    });
  }
  const tokens: string[] = [];
  let position = 0;
  while (position < source.length) {
    tokenPattern.lastIndex = position;
    const match = tokenPattern.exec(source);
    const token = match?.[1];
    if (match === null || token === undefined) {
      if (source.slice(position).trim() === "") break;
      const character = source.slice(position).trimStart().charAt(0);
      return err({
        code: "syntax",
        what: `unexpected character ${JSON.stringify(character)}`,
        where: "tokenize.ts: tokenize",
        why: `Only integers, variable names, the keywords ${quoted(KEYWORDS)}, the symbols ${quoted(SYMBOLS)}, parentheses and braces are part of Tuff syntax, so this character cannot be parsed.`,
        how: "Remove the character or replace it with one of the supported tokens.",
      });
    }
    tokens.push(token);
    position = tokenPattern.lastIndex;
  }
  return ok(tokens);
}
