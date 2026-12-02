import { andThen, err, map, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

// Grammar (tokens: integers, identifiers, 'let', '=', ';', '+', '-', '*', '(', ')', '{', '}'):
//   expr   := term (('+' | '-') term)*
//   term   := factor ('*' factor)*
//   factor := '-' factor | '(' expr ')' | block | IDENT | INTEGER
//   block  := '{' statements '}'
//   statements := ('let' IDENT '=' expr ';')* expr
//   program := statements
// A block opens a new scope; its bindings are visible only inside it.
export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  const result = andThen(tokenize(tuffSource), (tokens) => parseTokens(tokens));
  if (!result.ok) {
    return err({
      ...result.error,
      what: `Unsupported Tuff source ${JSON.stringify(tuffSource)}: ${result.error.what}`,
    });
  }
  return ok(result.value);
}

const isIdentifier = (token: string): boolean => /^[A-Za-z_]\w*$/.test(token) && token !== "let";

// Shown in messages in place of a token that is missing from the source.
const describeToken = (token: string | undefined): string =>
  token === undefined ? "end of source" : JSON.stringify(token);

// Splits the source into tokens; any other character is a failure.
function tokenize(source: string): Result<string[], ProjectError> {
  const tokenPattern = /\s*(\d+|[A-Za-z_]\w*|[=;(){}+*-])/y;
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
        where: "index.ts: tokenize",
        why: "Only integers, variable names, 'let', '=', ';', '+', '-', '*', parentheses and braces are part of Tuff syntax, so this character cannot be parsed.",
        how: "Remove the character or replace it with one of the supported tokens.",
      });
    }
    tokens.push(token);
    position = tokenPattern.lastIndex;
  }
  return ok(tokens);
}

// Recursive-descent parser over tokens. Each rule returns a Result,
// so a failure stops the parse and is reported to the caller.
function parseTokens(tokens: string[]): Result<number, ProjectError> {
  let position = 0;
  let scope: Scope = { bindings: new Map(), parent: undefined };
  const peek = (): string | undefined => tokens[position];
  const advance = (): string | undefined => tokens[position++];

  function expr(): Result<number, ProjectError> {
    let left = term();
    while (left.ok && (peek() === "+" || peek() === "-")) {
      const operator = advance();
      const right = term();
      if (!right.ok) return right;
      left = ok(operator === "+" ? left.value + right.value : left.value - right.value);
    }
    return left;
  }

  function term(): Result<number, ProjectError> {
    let left = factor();
    while (left.ok && peek() === "*") {
      advance();
      const right = factor();
      if (!right.ok) return right;
      left = ok(left.value * right.value);
    }
    return left;
  }

  function factor(): Result<number, ProjectError> {
    const token = advance();
    if (token === undefined) {
      return err({
        what: "unexpected end of source",
        where: "index.ts: factor",
        why: "The expression is incomplete: a value was expected after the last operator or opening bracket.",
        how: "Add an integer, a variable, '(' or '{' where the expression stops, or remove the trailing operator.",
      });
    }
    if (token === "-") {
      return map(factor(), (value) => -value);
    }
    if (token === "(") {
      const inner = expr();
      if (!inner.ok) return inner;
      const closing = advance();
      if (closing !== ")") {
        return err({
          what: `missing ')' to close '(', found ${describeToken(closing)}`,
          where: "index.ts: factor",
          why: "Every '(' must be matched by a ')' so the grouping of the expression is unambiguous.",
          how: "Add ')' after the expression inside the parentheses.",
        });
      }
      return inner;
    }
    if (token === "{") {
      return block();
    }
    if (/^\d+$/.test(token)) {
      return ok(Number(token));
    }
    if (isIdentifier(token)) {
      return lookup(token);
    }
    return err({
      what: `unexpected token ${JSON.stringify(token)}`,
      where: "index.ts: factor",
      why: "A value (an integer, a variable, '-', '(' or '{') must appear here, and this token cannot start a value.",
      how: "Replace the token with an integer, a declared variable, or a grouped expression.",
    });
  }

  // Runs a block in a fresh scope; the caller has already consumed '{'.
  function block(): Result<number, ProjectError> {
    const outer = scope;
    scope = { bindings: new Map(), parent: outer };
    const result = blockBody();
    scope = outer;
    return result;
  }

  // Bindings followed by a final expression; shared by the program and blocks.
  function statements(): Result<number, ProjectError> {
    while (peek() === "let") {
      advance();
      const name = advance();
      if (name === undefined || !isIdentifier(name)) {
        return err({
          what: `expected a variable name after 'let', found ${describeToken(name)}`,
          where: "index.ts: blockBody",
          why: "A 'let' binding must introduce a name that is an identifier and is not a keyword.",
          how: "Write 'let' followed by a name such as x, e.g. let x = 2;.",
        });
      }
      const equals = advance();
      if (equals !== "=") {
        return err({
          what: `expected '=' after 'let ${name}', found ${describeToken(equals)}`,
          where: "index.ts: blockBody",
          why: "A binding assigns its value with '=' placed directly after the name.",
          how: `Write 'let ${name} = <expression>;'.`,
        });
      }
      const value = expr();
      if (!value.ok) return value;
      const semicolon = advance();
      if (semicolon !== ";") {
        return err({
          what: `expected ';' after the value of '${name}', found ${describeToken(semicolon)}`,
          where: "index.ts: blockBody",
          why: "Each binding must end with ';' so the next statement or the final expression is unambiguous.",
          how: "Add ';' after the value expression.",
        });
      }
      if (scope.bindings.has(name)) {
        return err({
          what: `variable ${JSON.stringify(name)} is already declared in this block`,
          where: "index.ts: blockBody",
          why: "Each name may be bound only once per block, so a second binding of the same name is ambiguous.",
          how: "Rename one of the bindings or remove the duplicate; an inner block may shadow the name instead.",
        });
      }
      scope.bindings.set(name, value.value);
    }
    return expr();
  }

  function blockBody(): Result<number, ProjectError> {
    const result = statements();
    if (!result.ok) return result;
    const closing = advance();
    if (closing !== "}") {
      return err({
        what: `missing '}' to close '{', found ${describeToken(closing)}`,
        where: "index.ts: blockBody",
        why: "Every '{' must be matched by a '}' so the block's scope and final expression are unambiguous.",
        how: "Add '}' after the block's final expression.",
      });
    }
    return result;
  }

  function lookup(name: string): Result<number, ProjectError> {
    let current: Scope | undefined = scope;
    while (current !== undefined) {
      const value = current.bindings.get(name);
      if (value !== undefined) return ok(value);
      current = current.parent;
    }
    return err({
      what: `unknown variable ${JSON.stringify(name)}`,
      where: "index.ts: lookup",
      why: "A variable can be used only after it is declared in the current block or an enclosing one, and no such binding exists.",
      how: `Declare it first with 'let ${name} = <expression>;' in this block or an enclosing one.`,
    });
  }

  const result = statements();
  if (!result.ok) return result;
  const trailing = peek();
  if (trailing !== undefined) {
    return err({
      what: `unexpected token ${JSON.stringify(trailing)} after the end of the expression`,
      where: "index.ts: parseTokens",
      why: "The source must be one complete expression, so a token after it has no meaning.",
      how: "Remove the extra token or join it to the expression with an operator.",
    });
  }
  return result;
}

type Scope = {
  readonly bindings: Map<string, number>;
  readonly parent: Scope | undefined;
};
