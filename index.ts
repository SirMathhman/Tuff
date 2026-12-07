export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export const Ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export interface Diagnostic {
  message: string;
}

type Token =
  | { kind: "number"; value: number }
  | { kind: "plus" }
  | { kind: "minus" }
  | { kind: "star" }
  | { kind: "slash" }
  | { kind: "percent" };

function tokenize(source: string): Result<Token[], Diagnostic> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let j = i;
      while (j < source.length && source[j]! >= "0" && source[j]! <= "9") j++;
      tokens.push({ kind: "number", value: Number(source.slice(i, j)) });
      i = j;
      continue;
    }
    switch (ch) {
      case "+":
        tokens.push({ kind: "plus" });
        break;
      case "-":
        tokens.push({ kind: "minus" });
        break;
      case "*":
        tokens.push({ kind: "star" });
        break;
      case "/":
        tokens.push({ kind: "slash" });
        break;
      case "%":
        tokens.push({ kind: "percent" });
        break;
      default:
        return Err({ message: `Unexpected character ${JSON.stringify(ch)} at position ${i}` });
    }
    i++;
  }
  return Ok(tokens);
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Result<number, Diagnostic> {
    const result = this.parseExpression();
    if (!result.ok) return result;
    if (this.pos < this.tokens.length) {
      return Err({ message: `Unexpected token at position ${this.pos}` });
    }
    return result;
  }

  // expression := term (("+" | "-") term)*
  private parseExpression(): Result<number, Diagnostic> {
    let left = this.parseTerm();
    if (!left.ok) return left;
    while (this.peek()?.kind === "plus" || this.peek()?.kind === "minus") {
      const op = this.tokens[this.pos++]!;
      const right = this.parseTerm();
      if (!right.ok) return right;
      left = op.kind === "plus" ? Ok(left.value + right.value) : Ok(left.value - right.value);
    }
    return left;
  }

  // term := unary (("*" | "/" | "%") unary)*
  private parseTerm(): Result<number, Diagnostic> {
    let left = this.parseUnary();
    if (!left.ok) return left;
    while (
      this.peek()?.kind === "star" ||
      this.peek()?.kind === "slash" ||
      this.peek()?.kind === "percent"
    ) {
      const op = this.tokens[this.pos++]!;
      const right = this.parseUnary();
      if (!right.ok) return right;
      if (op.kind === "star") {
        left = Ok(left.value * right.value);
      } else if (op.kind === "slash") {
        if (right.value === 0) {
          return Err({ message: "Division by zero" });
        }
        left = Ok(Math.trunc(left.value / right.value));
      } else {
        if (right.value === 0) {
          return Err({ message: "Modulo by zero" });
        }
        left = Ok(Math.trunc(left.value) % Math.trunc(right.value));
      }
    }
    return left;
  }

  // unary := "-" unary | primary
  private parseUnary(): Result<number, Diagnostic> {
    if (this.peek()?.kind === "minus") {
      this.pos++;
      const operand = this.parseUnary();
      if (!operand.ok) return operand;
      return Ok(-operand.value);
    }
    return this.parsePrimary();
  }

  // primary := number | "(" expression ")"
  private parsePrimary(): Result<number, Diagnostic> {
    const token = this.peek();
    if (!token) {
      return Err({ message: `Unexpected end of input at position ${this.pos}` });
    }
    if (token.kind === "number") {
      this.pos++;
      return Ok(token.value);
    }
    return Err({ message: `Unexpected token at position ${this.pos}` });
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }
}

export function executeTuff(tuffSource: string): Result<number, Diagnostic> {
  const tokens = tokenize(tuffSource);
  if (!tokens.ok) return tokens;
  if (tokens.value.length === 0) {
    return Err({ message: `Invalid Tuff source: ${JSON.stringify(tuffSource)}` });
  }
  return new Parser(tokens.value).parse();
}
