import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { DepthBudget, MAX_DEPTH } from "../depth.ts";
import type { OperatorToken, Token } from "./lexer.ts";
import type { AstNode } from "./ast.ts";

/** Recursive-descent parser that converts a token stream into an AST. */
export class Parser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly budget = new DepthBudget(),
  ) {}

  parse(): Result<AstNode, Diagnostic> {
    const result = this.parseExpression();
    if (!result.ok) return result;
    if (this.pos < this.tokens.length) {
      return Err(this.unexpectedTokenError());
    }
    return result;
  }

  // expression := term (("+" | "-") term)*
  private parseExpression(): Result<AstNode, Diagnostic> {
    if (!this.budget.enter()) return Err(this.tooDeepError());
    let left = this.parseTerm();
    if (!left.ok) {
      this.budget.exit();
      return left;
    }
    while (this.isOperator("+", "-")) {
      const op = this.consumeOperator();
      const right = this.parseTerm();
      if (!right.ok) {
        this.budget.exit();
        return right;
      }
      left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
    }
    this.budget.exit();
    return left;
  }

  // term := unary (("*" | "/" | "%") unary)*
  private parseTerm(): Result<AstNode, Diagnostic> {
    if (!this.budget.enter()) return Err(this.tooDeepError());
    let left = this.parseUnary();
    if (!left.ok) {
      this.budget.exit();
      return left;
    }
    while (this.isOperator("*", "/", "%")) {
      const op = this.consumeOperator();
      const right = this.parseUnary();
      if (!right.ok) {
        this.budget.exit();
        return right;
      }
      left = Ok({ kind: "binary", operator: op, left: left.value, right: right.value });
    }
    this.budget.exit();
    return left;
  }

  // unary := "-" unary | primary
  private parseUnary(): Result<AstNode, Diagnostic> {
    if (this.peekOperator() !== "-") {
      return this.parsePrimary();
    }
    if (!this.budget.enter()) return Err(this.tooDeepError());
    this.pos++;
    const operand = this.parseUnary();
    this.budget.exit();
    if (!operand.ok) return operand;
    return Ok({ kind: "unary", operator: "-", operand: operand.value });
  }

  // primary := number
  private parsePrimary(): Result<AstNode, Diagnostic> {
    const token = this.peek();
    if (!token) {
      return Err({ message: `Unexpected end of input at position ${this.sourceEnd()}` });
    }
    if (token.kind === "number") {
      this.pos++;
      return Ok({ kind: "literal", value: token.value });
    }
    return Err(this.unexpectedTokenError());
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

  private unexpectedTokenError(): Diagnostic {
    const token = this.peek();
    const position = token ? token.start : this.sourceEnd();
    return { message: `Unexpected token at position ${position}` };
  }

  private tooDeepError(): Diagnostic {
    return { message: `Expression nesting too deep (max ${MAX_DEPTH})` };
  }

  private sourceEnd(): number {
    const last = this.tokens[this.tokens.length - 1];
    return last ? last.end : 0;
  }
}
