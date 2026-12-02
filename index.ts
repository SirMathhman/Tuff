import { andThen, err, map, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

// Grammar (tokens: integers, identifiers, 'let', '=', ';', '+', '-', '*', '(', ')', '{', '}'):
//   expr   := term (('+' | '-') term)*
//   term   := factor ('*' factor)*
//   factor := '-' factor | '(' expr ')' | block | IDENT | INTEGER
//   block  := '{' ('let' IDENT '=' expr ';')* expr '}'
// A block opens a new scope; its bindings are visible only inside it.
export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  const result = andThen(tokenize(tuffSource), (tokens) => parseTokens(tokens));
  if (!result.ok) {
    return err({
      what: `Unsupported Tuff source: ${JSON.stringify(tuffSource)}`,
      where: "index.ts: interpretTuff",
      why: `${result.error}. Tuff source must be integers and variables declared with 'let' inside braces, combined with '+', '-', '*' and grouping by parentheses or braces, such as 2 + 3, (2 + 3) * 4 or { let x = 2 + 3; x } * 4.`,
      how: 'Fix the reported problem so the source uses only integers, declared variables, "+", "-", "*" and balanced grouping, e.g. interpretTuff("{ let x = 2 + 3; x } * 4").',
    });
  }
  return ok(result.value);
}

type Failure = string;

type Scope = {
  readonly bindings: Map<string, number>;
  readonly parent: Scope | undefined;
};

const isIdentifier = (token: string): boolean => /^[A-Za-z_]\w*$/.test(token) && token !== "let";

// Splits the source into tokens; any other character is a failure.
function tokenize(source: string): Result<string[], Failure> {
  const tokenPattern = /\s*(\d+|[A-Za-z_]\w*|[=;(){}+*-])/y;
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
  let scope: Scope = { bindings: new Map(), parent: undefined };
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
      return err("unexpected end of source, expected an integer, a variable, '-', '(' or '{'");
    }
    if (token === "-") {
      return map(factor(), (value) => -value);
    }
    if (token === "(") {
      const inner = expr();
      if (!inner.ok) return inner;
      if (advance() !== ")") {
        return err("missing ')' to close '('");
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
    return err(`unexpected token ${JSON.stringify(token)}, expected an integer, a variable, '-', '(' or '{'`);
  }

  // Runs a block in a fresh scope; the caller has already consumed '{'.
  function block(): Result<number, Failure> {
    const outer = scope;
    scope = { bindings: new Map(), parent: outer };
    const result = blockBody();
    scope = outer;
    return result;
  }

  function blockBody(): Result<number, Failure> {
    while (peek() === "let") {
      advance();
      const name = advance();
      if (name === undefined || !isIdentifier(name)) {
        return err("expected a variable name after 'let'");
      }
      if (advance() !== "=") {
        return err(`expected '=' after 'let ${name}'`);
      }
      const value = expr();
      if (!value.ok) return value;
      if (advance() !== ";") {
        return err(`expected ';' after the value of '${name}'`);
      }
      if (scope.bindings.has(name)) {
        return err(`variable ${JSON.stringify(name)} is already declared in this block`);
      }
      scope.bindings.set(name, value.value);
    }
    const result = expr();
    if (!result.ok) return result;
    if (advance() !== "}") {
      return err("missing '}' to close '{'");
    }
    return result;
  }

  function lookup(name: string): Result<number, Failure> {
    let current: Scope | undefined = scope;
    while (current !== undefined) {
      const value = current.bindings.get(name);
      if (value !== undefined) return ok(value);
      current = current.parent;
    }
    return err(`unknown variable ${JSON.stringify(name)}`);
  }

  const result = expr();
  if (!result.ok) return result;
  const trailing = peek();
  if (trailing !== undefined) {
    return err(`unexpected token ${JSON.stringify(trailing)} after the end of the expression`);
  }
  return result;
}
