import { err, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

const KEYWORDS = new Set(["let", "mut", "true", "false"]);

export const isIdentifier = (token: string): boolean => /^[A-Za-z_]\w*$/.test(token) && !KEYWORDS.has(token);

// Shown in messages in place of a token that is missing from the source.
export const describeToken = (token: string | undefined): string =>
  token === undefined ? "end of source" : JSON.stringify(token);

// Splits the source into tokens; any other character is a failure.
export function tokenize(source: string): Result<string[], ProjectError> {
  const tokenPattern = /\s*(\d+|[A-Za-z_]\w*|&&|\|\||<=|>=|==|!=|[=;(){}+*/%&!<>-])/y;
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
        what: `unexpected character ${JSON.stringify(character)}`,
        where: "tokenize.ts: tokenize",
        why: "Only integers, variable names, 'let', '=', ';', '+', '-', '*', '/', '%', '&', '!', '&&', '||', '<', '<=', '>', '>=', '==', '!=', parentheses and braces are part of Tuff syntax, so this character cannot be parsed.",
        how: "Remove the character or replace it with one of the supported tokens.",
      });
    }
    tokens.push(token);
    position = tokenPattern.lastIndex;
  }
  return ok(tokens);
}
