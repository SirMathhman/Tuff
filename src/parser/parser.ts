import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { OperatorToken, Token } from "./lexer.ts";
import type { AstNode } from "./ast.ts";

const MAX_DEPTH = 200;

export class Parser {
  private pos = 0;

  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Result<AstNode, Diagnostic> {
    const result = this.parseExpression();
    if (!result.ok) return result;
    if (this.pos < this.tokens.length) {
      return Err({ message: `Unexpected token at position ${this.pos}` });
    }
    return result;
  }

  // expression := term (("+" | "-") term)*
  private parseExpression(): Result<AstNode, Diagnostic> {
    const depthError = this.enter();
    if (depthError) return Err(depthError);
    let left = this.parseTerm();
    if (!left.ok) {
      this.depth--;
      return left;
    }
    while (this.isOperator("+", "-")) {
      const op = this.consumeOperator();
      const right = this.parseTerm();
      if (!right.ok) {
        this.depth--;
        return right;
      }
      left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
    }
    this.depth--;
    return left;
  }

  // term := unary (("*" | "/" | "%") unary)*
  private parseTerm(): Result<AstNode, Diagnostic> {
    const depthError = this.enter();
    if (depthError) return Err(depthError);
    let left = this.parseUnary();
    if (!left.ok) {
      this.depth--;
      return left;
    }
    while (this.isOperator("*", "/", "%")) {
      const op = this.consumeOperator();
      const right = this.parseUnary();
      if (!right.ok) {
        this.depth--;
        return right;
      }
      left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
    }
    this.depth--;
    return left;
  }

  // unary := "-" unary | primary
  private parseUnary(): Result<AstNode, Diagnostic> {
    if (this.peekOperator() === "-") {
      this.pos++;
      const operand = this.parseUnary();
      if (!operand.ok) return operand;
      return Ok({ kind: "unary", operator: "-", operand: operand.value });
    }
    return this.parsePrimary();
  }

  // primary := number
  private parsePrimary(): Result<AstNode, Diagnostic> {
    const token = this.peek();
    if (!token) {
      return Err({ message: `Unexpected end of input at position ${this.pos}` });
    }
    if (token.kind === "number") {
      this.pos++;
      return Ok({ kind: "literal", value: token.value });
    }
    return Err({ message: `Unexpected token at position ${this.pos}` });
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private peekOperator(): OperatorToken | undefined {
    const token = this.peek();
    return token?.kind === "operator" ? token.operator : undefined;
  }

  private isOperator(...operators: OperatorToken[]): boolean {
    const op = this.peekOperator();
    return op !== undefined && operators.includes(op);
  }

  private consumeOperator(): OperatorToken {
    const token = this.tokens[this.pos++]!;
    if (token.kind !== "operator") {
      // Unreachable: callers only invoke this after isOperator() confirms an operator token.
      throw new Error("consumeOperator called on non-operator token");
    }
    return token.operator;
  }

  private enter(): Diagnostic | undefined {
    this.depth++;
    if (this.depth > MAX_DEPTH) {
      return { message: `Expression nesting too deep (max ${MAX_DEPTH})` };
    }
    return undefined;
  }
}
