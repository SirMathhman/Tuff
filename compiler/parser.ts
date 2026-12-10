import type { Error, Result } from "../types.ts";
import { err } from "../types.ts";

export type Statement = LetStatement | ExpressionStatement | BlockStatement;

export interface LetStatement {
  kind: "let";
  name: string;
  init: Expression;
  mutable: boolean;
}

export interface ExpressionStatement {
  kind: "expr";
  expression: Expression;
}

export interface BlockStatement {
  kind: "block";
  statements: Statement[];
}

export type Expression =
  | NumberLiteral
  | TemplateLiteral
  | Identifier
  | BlockExpression
  | BorrowExpression
  | DerefExpression
  | BinaryExpression
  | AssignExpression
  | CallExpression
  | MemberExpression;

export interface NumberLiteral {
  kind: "number";
  text: string;
}

export interface TemplateLiteral {
  kind: "template";
  text: string;
}

export interface Identifier {
  kind: "identifier";
  name: string;
}

export interface BlockExpression {
  kind: "blockExpr";
  statements: Statement[];
}

export interface BorrowExpression {
  kind: "borrow";
  operand: Expression;
}

export interface DerefExpression {
  kind: "deref";
  operand: Expression;
}

export interface BinaryExpression {
  kind: "binary";
  op: string;
  left: Expression;
  right: Expression;
}

export interface AssignExpression {
  kind: "assign";
  target: Expression;
  value: Expression;
}

export interface CallExpression {
  kind: "call";
  callee: Expression;
  args: Expression[];
}

export interface MemberExpression {
  kind: "member";
  object: Expression;
  property: string;
}

interface Token {
  // ident | number | template | punct | eof
  kind: string;
  text: string;
  offset: number;
}

const PUNCTUATION = [
  "===",
  "!==",
  "<=",
  ">=",
  "==",
  "!=",
  "&&",
  "||",
  ";",
  "{",
  "}",
  "(",
  ")",
  "=",
  "&",
  "*",
  "+",
  "-",
  "/",
  "%",
  "<",
  ">",
  ".",
  ",",
];

class ParseError {
  constructor(readonly message: string) {}
}

class Lexer {
  private pos = 0;

  constructor(private source: string) {}

  tokenize(): Token[] {
    const tokens: Token[] = [];
    for (;;) {
      this.skipWhitespace();
      if (this.pos >= this.source.length) {
        tokens.push({ kind: "eof", text: "", offset: this.pos });
        return tokens;
      }
      const offset = this.pos;
      const char = this.source[this.pos] as string;
      if (/[A-Za-z_]/.test(char)) {
        const start = this.pos;
        while (
          this.pos < this.source.length &&
          /[A-Za-z0-9_]/.test(this.source[this.pos] as string)
        ) {
          this.pos++;
        }
        tokens.push({
          kind: "ident",
          text: this.source.slice(start, this.pos),
          offset,
        });
      } else if (/[0-9]/.test(char)) {
        const start = this.pos;
        this.pos++;
        if (
          this.source[this.pos] === "." &&
          /[0-9]/.test(this.source[this.pos + 1] ?? "")
        ) {
          this.pos++;
          while (
            this.pos < this.source.length &&
            /[0-9]/.test(this.source[this.pos] as string)
          ) {
            this.pos++;
          }
        }
        tokens.push({
          kind: "number",
          text: this.source.slice(start, this.pos),
          offset,
        });
      } else if (char === "`") {
        this.pos++;
        const start = this.pos;
        while (this.pos < this.source.length && this.source[this.pos] !== "`") {
          this.pos++;
        }
        if (this.pos >= this.source.length) {
          throw new ParseError(
            `Unexpected character '\`' at offset ${offset}: the template literal is not closed`
          );
        }
        const text = this.source.slice(start, this.pos);
        this.pos++;
        tokens.push({ kind: "template", text: "`" + text + "`", offset });
      } else {
        const punct = PUNCTUATION.find((p) => this.source.startsWith(p, this.pos));
        if (punct === undefined) {
          throw new ParseError(
            `Unexpected character '${char}' at offset ${offset}`
          );
        }
        this.pos += punct.length;
        tokens.push({ kind: "punct", text: punct, offset });
      }
    }
  }

  private skipWhitespace(): void {
    while (
      this.pos < this.source.length &&
      /\s/.test(this.source[this.pos] as string)
    ) {
      this.pos++;
    }
  }
}

class Parser {
  private pos = 0;

  constructor(private tokens: Token[]) {}

  parseProgram(): Statement[] {
    const statements: Statement[] = [];
    while (this.peek().kind !== "eof") {
      statements.push(this.parseStatement());
    }
    return statements;
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? { kind: "eof", text: "", offset: -1 };
  }

  private next(): Token {
    const token = this.peek();
    this.pos++;
    return token;
  }

  private atPunct(text: string): boolean {
    const token = this.peek();
    return token.kind === "punct" && token.text === text;
  }

  private expectPunct(text: string): Token {
    const token = this.peek();
    if (!(token.kind === "punct" && token.text === text)) {
      throw new ParseError(
        `Expected '${text}' but found ${this.describe(token)} at offset ${token.offset}`
      );
    }
    return this.next();
  }

  private expectIdent(): Token {
    const token = this.peek();
    if (token.kind !== "ident") {
      throw new ParseError(
        `Expected a variable name but found ${this.describe(token)} at offset ${token.offset}`
      );
    }
    return this.next();
  }

  private describe(token: Token): string {
    if (token.kind === "eof") return "end of program";
    return `'${token.text}'`;
  }

  private parseStatement(): Statement {
    const token = this.peek();
    if (token.kind === "ident" && token.text === "let") {
      return this.parseLet();
    }
    if (this.atPunct("{")) {
      return this.parseBlockStatement();
    }
    return this.parseExpressionStatement();
  }

  private parseLet(): Statement {
    this.next(); // "let"
    let mutable = false;
    const maybeMut = this.peek();
    if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
      this.next();
      mutable = true;
    }
    const name = this.expectIdent();
    this.expectPunct("=");
    const init = this.parseExpression();
    this.expectStatementEnd();
    return { kind: "let", name: name.text, init: init, mutable: mutable };
  }

  private parseBlockStatement(): Statement {
    this.expectPunct("{");
    const statements = this.parseBlockStatements();
    return { kind: "block", statements: statements };
  }

  private parseBlockStatements(): Statement[] {
    const statements: Statement[] = [];
    while (!this.atPunct("}")) {
      if (this.peek().kind === "eof") {
        const token = this.peek();
        throw new ParseError(
          `Expected '}' but found end of program at offset ${token.offset}`
        );
      }
      statements.push(this.parseStatement());
    }
    this.expectPunct("}");
    return statements;
  }

  private parseExpressionStatement(): Statement {
    const expression = this.parseExpression();
    this.expectStatementEnd();
    return { kind: "expr", expression: expression };
  }

  // A statement ends with ';'. The semicolon may be omitted only when the
  // statement is the last in its block or program.
  private expectStatementEnd(): void {
    if (this.atPunct(";")) {
      this.next();
      return;
    }
    const token = this.peek();
    if (
      token.kind === "eof" ||
      (token.kind === "punct" && token.text === "}")
    ) {
      return;
    }
    throw new ParseError(
      `Expected ';' but found ${this.describe(token)} at offset ${token.offset}`
    );
  }

  private parseExpression(): Expression {
    const left = this.parseBinary(0);
    if (this.atPunct("=")) {
      this.next();
      const value = this.parseExpression();
      return { kind: "assign", target: left, value: value };
    }
    return left;
  }

  // Precedence tiers, loosest first.
  private static readonly TIERS: string[][] = [
    ["||"],
    ["&&"],
    ["==", "!="],
    ["<", ">", "<=", ">="],
    ["+", "-"],
    ["*", "/", "%"],
  ];

  private parseBinary(tier: number): Expression {
    const operators = Parser.TIERS[tier];
    if (operators === undefined) return this.parseUnary();
    let left = this.parseBinary(tier + 1);
    while (operators.includes(this.peek().kind === "punct" ? this.peek().text : "")) {
      const op = this.next().text;
      const right = this.parseBinary(tier + 1);
      left = { kind: "binary", op: op, left: left, right: right };
    }
    return left;
  }

  private parseUnary(): Expression {
    if (this.atPunct("&")) {
      this.next();
      return { kind: "borrow", operand: this.parseUnary() };
    }
    if (this.atPunct("*")) {
      this.next();
      return { kind: "deref", operand: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expression {
    let expression = this.parsePrimary();
    for (;;) {
      if (this.atPunct(".")) {
        this.next();
        const property = this.expectIdent();
        expression = {
          kind: "member",
          object: expression,
          property: property.text,
        };
      } else if (this.atPunct("(")) {
        this.next();
        const args: Expression[] = [];
        if (!this.atPunct(")")) {
          for (;;) {
            args.push(this.parseExpression());
            if (!this.atPunct(",")) break;
            this.next();
          }
        }
        this.expectPunct(")");
        expression = { kind: "call", callee: expression, args: args };
      } else {
        return expression;
      }
    }
  }

  private parsePrimary(): Expression {
    const token = this.peek();
    if (token.kind === "number") {
      this.next();
      return { kind: "number", text: token.text };
    }
    if (token.kind === "template") {
      this.next();
      return { kind: "template", text: token.text };
    }
    if (token.kind === "ident") {
      this.next();
      return { kind: "identifier", name: token.text };
    }
    if (this.atPunct("(")) {
      this.next();
      const expression = this.parseExpression();
      this.expectPunct(")");
      return expression;
    }
    if (this.atPunct("{")) {
      this.next();
      const statements = this.parseBlockStatements();
      return { kind: "blockExpr", statements: statements };
    }
    throw new ParseError(
      `Expected an expression but found ${this.describe(token)} at offset ${token.offset}`
    );
  }
}

export function parseTuff(tuffSource: string): Result<Statement[], Error> {
  try {
    const tokens = new Lexer(tuffSource).tokenize();
    const statements = new Parser(tokens).parseProgram();
    return { isOk: true, value: statements };
  } catch (e) {
    return err({
      kind: "compile",
      message:
        e instanceof ParseError
          ? `The Tuff program failed to parse: ${e.message}`
          : `The Tuff program failed to parse: ${String(e)}`,
      context: `parseTuff parsing the Tuff program: ${tuffSource}`,
      purpose: "A Tuff program must be written in valid Tuff syntax",
      fix: "Fix the Tuff program's syntax at the reported location",
    });
  }
}