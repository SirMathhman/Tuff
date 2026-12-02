import { andThen, err, map, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

// Grammar (tokens are integers, '+', '-', '*', '(' ')' '{' and '}'):
//   expr   := term (('+' | '-') term)*
//   term   := factor ('*' factor)*
//   factor := '-' factor | '(' expr ')' | '{' expr '}' | INTEGER
export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  const result = andThen(tokenize(tuffSource), (tokens) => parseTokens(tokens));
  if (!result.ok) {
    return err({
      what: `Unsupported Tuff source: ${JSON.stringify(tuffSource)}`,
      where: "index.ts: interpretTuff",
      why: `${result.error}. Tuff source must be integers combined with '+', '-', '*' and grouping by parentheses or braces, such as 2 + 3, (2 + 3) * 4 or { 2 + 3 } * 4.`,
      how: 'Fix the reported problem so the source uses only integers, "+", "-", "*" and balanced grouping, e.g. interpretTuff("{ 2 + 3 } * 4").',
    });
  }
  return ok(result.value);
}

type Failure = string;

// Splits the source into tokens; any other character is a failure.
function tokenize(source: string): Result<string[], Failure> {
  const tokenPattern = /\s*(\d+|[(){}+*-])/y;
  const tokens: string[] = [];
  let position = 0;
  while (position < source.length) {
    tokenPattern.lastIndex = position;
    const match = tokenPattern.exec(source);
    const token = match?.[1];
    if (match === null || token === undefined) {
      if (source.slice(position).trim() === "") break;
      return err(`unexpected character ${JSON.stringify(source.slice(position).trimStart().charAt(0))}`);
    }
    tokens.push(token);
    position = tokenPattern.lastIndex;
  }
  return ok(tokens);
}

// Recursive-descent parser over validated tokens. Each rule returns a Result,
// so a failure stops the parse and is reported to the caller.
function parseTokens(tokens: string[]): Result<number, Failure> {
  let position = 0;
  const peek = (): string | undefined => tokens[position];
  const advance = (): string | undefined => tokens[position++];

  function expr(): Result<number, Failure> {
    let left = term();
    while (left.ok && (peek() === "+" || peek() === "-")) {
      const operator = advance();
      const right = term();
      if (!right.ok) return right;
      left = ok(operator === "+" ? left.value + right.value : left.value - right.value);
    }
    return left;
  }

  function term(): Result<number, Failure> {
    let left = factor();
    while (left.ok && peek() === "*") {
      advance();
      const right = factor();
      if (!right.ok) return right;
      left = ok(left.value * right.value);
    }
    return left;
  }

  function factor(): Result<number, Failure> {
    const token = advance();
    if (token === undefined) {
      return err("unexpected end of source, expected an integer, '-' or '('");
    }
    if (token === "-") {
      return map(factor(), (value) => -value);
    }
    if (token === "(" || token === "{") {
      const closer = token === "(" ? ")" : "}";
      const inner = expr();
      if (!inner.ok) return inner;
      if (advance() !== closer) {
        return err(`missing '${closer}' to close '${token}'`);
      }
      return inner;
    }
    if (/^\d+$/.test(token)) {
      return ok(Number(token));
    }
    return err(`unexpected token ${JSON.stringify(token)}, expected an integer, '-' or '('`);
  }

  const result = expr();
  if (!result.ok) return result;
  const trailing = peek();
  if (trailing !== undefined) {
    return err(`unexpected token ${JSON.stringify(trailing)} after the end of the expression`);
  }
  return result;
}
