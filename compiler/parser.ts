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

// Internal parse results carry a ParseError; the exported boundary converts
// it to a TuffError. Nothing in this module throws.
type ParseResult<T> = Result<T, ParseError>;

function fail(message: string): ParseResult<never> {
  return { isOk: false, error: new ParseError(message) };
}

class Lexer {
  private pos = 0;

  constructor(private source: string) {}

  tokenize(): ParseResult<Token[]> {
    const tokens: Token[] = [];
    for (;;) {
      this.skipWhitespace();
      if (this.pos >= this.source.length) {
        tokens.push({ kind: "eof", text: "", offset: this.pos });
        return { isOk: true, value: tokens };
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
          return fail(
            `Unexpected character '\`' at offset ${offset}: the template literal is not closed`
          );
        }
        const text = this.source.slice(start, this.pos);
        this.pos++;
        tokens.push({ kind: "template", text: "`" + text + "`", offset });
      } else {
        const punct = PUNCTUATION.find((p) =>
          this.source.startsWith(p, this.pos)
        );
        if (punct === undefined) {
          return fail(`Unexpected character '${char}' at offset ${offset}`);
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

  parseProgram(): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (this.peek().kind !== "eof") {
      const statement = this.parseStatement();
      if (!statement.isOk) return statement;
      statements.push(statement.value);
    }
    return { isOk: true, value: statements };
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

  private expectPunct(text: string): ParseResult<Token> {
    const token = this.peek();
    if (!(token.kind === "punct" && token.text === text)) {
      return fail(
        `Expected '${text}' but found ${this.describe(token)} at offset ${token.offset}`
      );
    }
    return { isOk: true, value: this.next() };
  }

  private expectIdent(): ParseResult<Token> {
    const token = this.peek();
    if (token.kind !== "ident") {
      return fail(
        `Expected a variable name but found ${this.describe(token)} at offset ${token.offset}`
      );
    }
    return { isOk: true, value: this.next() };
  }

  private describe(token: Token): string {
    if (token.kind === "eof") return "end of program";
    return `'${token.text}'`;
  }

  private parseStatement(): ParseResult<Statement> {
    const token = this.peek();
    if (token.kind === "ident" && token.text === "let") {
      return this.parseLet();
    }
    if (this.atPunct("{")) {
      return this.parseBlockStatement();
    }
    return this.parseExpressionStatement();
  }

  private parseLet(): ParseResult<Statement> {
    this.next(); // "let"
    let mutable = false;
    const maybeMut = this.peek();
    if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
      this.next();
      mutable = true;
    }
    const name = this.expectIdent();
    if (!name.isOk) return name;
    const equals = this.expectPunct("=");
    if (!equals.isOk) return equals;
    const init = this.parseExpression();
    if (!init.isOk) return init;
    const end = this.expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "let",
        name: name.value.text,
        init: init.value,
        mutable: mutable,
      },
    };
  }

  private parseBlockStatement(): ParseResult<Statement> {
    const open = this.expectPunct("{");
    if (!open.isOk) return open;
    const statements = this.parseBlockStatements();
    if (!statements.isOk) return statements;
    return {
      isOk: true,
      value: { kind: "block", statements: statements.value },
    };
  }

  private parseBlockStatements(): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (!this.atPunct("}")) {
      if (this.peek().kind === "eof") {
        const token = this.peek();
        return fail(
          `Expected '}' but found end of program at offset ${token.offset}`
        );
      }
      const statement = this.parseStatement();
      if (!statement.isOk) return statement;
      statements.push(statement.value);
    }
    const close = this.expectPunct("}");
    if (!close.isOk) return close;
    return { isOk: true, value: statements };
  }

  private parseExpressionStatement(): ParseResult<Statement> {
    const expression = this.parseExpression();
    if (!expression.isOk) return expression;
    const end = this.expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: { kind: "expr", expression: expression.value },
    };
  }

  // A statement ends with ';'. The semicolon may be omitted only when the
  // statement is the last in its block or program.
  private expectStatementEnd(): ParseResult<Token> {
    if (this.atPunct(";")) {
      return { isOk: true, value: this.next() };
    }
    const token = this.peek();
    if (
      token.kind === "eof" ||
      (token.kind === "punct" && token.text === "}")
    ) {
      return { isOk: true, value: token };
    }
    return fail(
      `Expected ';' but found ${this.describe(token)} at offset ${token.offset}`
    );
  }

  private parseExpression(): ParseResult<Expression> {
    const left = this.parseBinary(0);
    if (!left.isOk) return left;
    if (this.atPunct("=")) {
      this.next();
      const value = this.parseExpression();
      if (!value.isOk) return value;
      return {
        isOk: true,
        value: { kind: "assign", target: left.value, value: value.value },
      };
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

  private parseBinary(tier: number): ParseResult<Expression> {
    const operators = Parser.TIERS[tier];
    if (operators === undefined) return this.parseUnary();
    let left = this.parseBinary(tier + 1);
    if (!left.isOk) return left;
    while (
      operators.includes(this.peek().kind === "punct" ? this.peek().text : "")
    ) {
      const op = this.next().text;
      const right = this.parseBinary(tier + 1);
      if (!right.isOk) return right;
      left = {
        isOk: true,
        value: { kind: "binary", op: op, left: left.value, right: right.value },
      };
    }
    return left;
  }

  private parseUnary(): ParseResult<Expression> {
    if (this.atPunct("&")) {
      this.next();
      const operand = this.parseUnary();
      if (!operand.isOk) return operand;
      return { isOk: true, value: { kind: "borrow", operand: operand.value } };
    }
    if (this.atPunct("*")) {
      this.next();
      const operand = this.parseUnary();
      if (!operand.isOk) return operand;
      return { isOk: true, value: { kind: "deref", operand: operand.value } };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ParseResult<Expression> {
    let expression = this.parsePrimary();
    if (!expression.isOk) return expression;
    for (;;) {
      if (this.atPunct(".")) {
        this.next();
        const property = this.expectIdent();
        if (!property.isOk) return property;
        expression = {
          isOk: true,
          value: {
            kind: "member",
            object: expression.value,
            property: property.value.text,
          },
        };
      } else if (this.atPunct("(")) {
        this.next();
        const args: Expression[] = [];
        if (!this.atPunct(")")) {
          for (;;) {
            const arg = this.parseExpression();
            if (!arg.isOk) return arg;
            args.push(arg.value);
            if (!this.atPunct(",")) break;
            this.next();
          }
        }
        const close = this.expectPunct(")");
        if (!close.isOk) return close;
        expression = {
          isOk: true,
          value: { kind: "call", callee: expression.value, args: args },
        };
      } else {
        return expression;
      }
    }
  }

  private parsePrimary(): ParseResult<Expression> {
    const token = this.peek();
    if (token.kind === "number") {
      this.next();
      return { isOk: true, value: { kind: "number", text: token.text } };
    }
    if (token.kind === "template") {
      this.next();
      return { isOk: true, value: { kind: "template", text: token.text } };
    }
    if (token.kind === "ident") {
      this.next();
      return { isOk: true, value: { kind: "identifier", name: token.text } };
    }
    if (this.atPunct("(")) {
      this.next();
      const expression = this.parseExpression();
      if (!expression.isOk) return expression;
      const close = this.expectPunct(")");
      if (!close.isOk) return close;
      return expression;
    }
    if (this.atPunct("{")) {
      this.next();
      const statements = this.parseBlockStatements();
      if (!statements.isOk) return statements;
      return {
        isOk: true,
        value: { kind: "blockExpr", statements: statements.value },
      };
    }
    return fail(
      `Expected an expression but found ${this.describe(token)} at offset ${token.offset}`
    );
  }
}

export function parseTuff(tuffSource: string): Result<Statement[], Error> {
  try {
    const lexed = new Lexer(tuffSource).tokenize();
    if (!lexed.isOk) return parseError(lexed.error.message, tuffSource);
    const parsed = new Parser(lexed.value).parseProgram();
    if (!parsed.isOk) return parseError(parsed.error.message, tuffSource);
    return { isOk: true, value: parsed.value };
  } catch (e) {
    // Nothing in this module throws; an exception here is an internal bug.
    return parseError(String(e), tuffSource);
  }
}

function parseError(message: string, tuffSource: string): Result<never, Error> {
  return err({
    kind: "compile",
    message: `The Tuff program failed to parse: ${message}`,
    context: `parseTuff parsing the Tuff program: ${tuffSource}`,
    purpose: "A Tuff program must be written in valid Tuff syntax",
    fix: "Fix the Tuff program's syntax at the reported location",
  });
}