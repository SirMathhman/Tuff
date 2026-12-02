/** A successful outcome. */
export interface Ok<T> {
  ok: true;
  value: T;
}
/** A failed outcome. */
export interface Err<E> {
  ok: false;
  error: E;
}
/** Either a successful value or a failure. */
export type Result<T, E> = Ok<T> | Err<E>;

/** A position in the source with a message. */
export interface SourceError {
  position: number;
  message: string;
}
/** Source text that is not a valid Tuff expression. */
export interface InvalidSourceError extends SourceError {
  kind: "invalid-source";
}
/** A division whose divisor is zero. */
export interface DivisionByZeroError extends SourceError {
  kind: "division-by-zero";
}
/** A structured interpretation failure. */
export type TuffError = InvalidSourceError | DivisionByZeroError;

interface NumberToken {
  kind: "number";
  value: number;
  position: number;
}
interface OpToken {
  kind: "op";
  op: "+" | "-" | "*" | "/";
  position: number;
}
type Token = NumberToken | OpToken;

function invalid(position: number, message: string): Err<TuffError> {
  return { ok: false, error: { kind: "invalid-source", position, message } };
}

function tokenize(source: string): Result<Token[], TuffError> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i] ?? "";
    if (/\s/.test(c)) {
      i++;
    } else if (/\d/.test(c)) {
      const start = i;
      while (i < source.length && /\d/.test(source[i] ?? "")) i++;
      tokens.push({ kind: "number", value: Number(source.slice(start, i)), position: start });
    } else if (c === "+" || c === "-" || c === "*" || c === "/") {
      tokens.push({ kind: "op", op: c, position: i });
      i++;
    } else {
      return invalid(i, `Unexpected character "${c}".`);
    }
  }
  return { ok: true, value: tokens };
}

/**
 * Evaluates tokens with standard precedence: `*` and `/` bind tighter than `+` and `-`.
 * Division truncates toward zero.
 */
function evaluate(tokens: Token[], sourceLength: number): Result<number, TuffError> {
  let index = 0;

  const operand = (): Result<number, TuffError> => {
    const token = tokens[index];
    if (token?.kind !== "number") {
      return invalid(token?.position ?? sourceLength, "Expected a number.");
    }
    index++;
    return { ok: true, value: token.value };
  };

  const term = (): Result<number, TuffError> => {
    const first = operand();
    if (!first.ok) return first;
    let value = first.value;
    for (;;) {
      const token = tokens[index];
      if (token?.kind !== "op" || (token.op !== "*" && token.op !== "/")) {
        return { ok: true, value };
      }
      index++;
      const right = operand();
      if (!right.ok) return right;
      if (token.op === "*") {
        value *= right.value;
      } else if (right.value === 0) {
        return { ok: false, error: { kind: "division-by-zero", position: token.position, message: "Division by zero." } };
      } else {
        value = Math.trunc(value / right.value);
      }
    }
  };

  const expression = (): Result<number, TuffError> => {
    const first = term();
    if (!first.ok) return first;
    let value = first.value;
    for (;;) {
      const token = tokens[index];
      if (token?.kind !== "op" || (token.op !== "+" && token.op !== "-")) {
        return { ok: true, value };
      }
      index++;
      const right = term();
      if (!right.ok) return right;
      value = token.op === "+" ? value + right.value : value - right.value;
    }
  };

  const result = expression();
  if (!result.ok) return result;
  const leftover = tokens[index];
  if (leftover) return invalid(leftover.position, "Unexpected token.");
  return result;
}

/**
 * Interprets Tuff source code: integer arithmetic with +, -, *, and /.
 * @param tuffSource The Tuff source code.
 * @returns Ok with the resulting exit code, or Err describing the failure.
 */
export function interpretTuff(tuffSource: string): Result<number, TuffError> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  return evaluate(tokens.value, tuffSource.length);
}
