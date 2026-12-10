import type { Error, Result } from "../types.ts";
import { err } from "../types.ts";

/** A Tuff statement: a let binding, an expression statement, or a block. */
export type Statement = LetStatement | ExpressionStatement | BlockStatement;

/** A let binding: a name, an initializer, and whether the binding is mutable. */
export interface LetStatement {
  kind: "let";
  name: string;
  init: Expression;
  mutable: boolean;
}

/** An expression statement; its value is discarded unless it is the final statement of a program or block. */
export interface ExpressionStatement {
  kind: "expr";
  expression: Expression;
}

/** A block statement: nested statements whose value is discarded. */
export interface BlockStatement {
  kind: "block";
  statements: Statement[];
}

/** Any Tuff expression. */
export type Expression =
  | NumberLiteral
  | TemplateLiteral
  | BooleanLiteral
  | CharacterLiteral
  | Identifier
  | BlockExpression
  | BorrowExpression
  | DerefExpression
  | BinaryExpression
  | AssignExpression
  | CallExpression
  | MemberExpression;

/** A numeric literal, kept as written in the source. */
export interface NumberLiteral {
  kind: "number";
  text: string;
}

/** A template literal, kept as written in the source. */
export interface TemplateLiteral {
  kind: "template";
  text: string;
}

/** A true or false literal. */
export interface BooleanLiteral {
  kind: "boolean";
  text: string;
}

/** A character literal; its value is the character's code point. */
export interface CharacterLiteral {
  kind: "character";
  char: string;
}

/** A name: a let-declared variable or a runtime-provided name. */
export interface Identifier {
  kind: "identifier";
  name: string;
}

/** A block in expression position; its value is its final expression's value. */
export interface BlockExpression {
  kind: "blockExpr";
  statements: Statement[];
}

/** A borrow: &E creates a reference to its operand. */
export interface BorrowExpression {
  kind: "borrow";
  operand: Expression;
}

/** A dereference: *E reads the value a reference points to. */
export interface DerefExpression {
  kind: "deref";
  operand: Expression;
}

/** A binary operation: left op right. */
export interface BinaryExpression {
  kind: "binary";
  op: string;
  left: Expression;
  right: Expression;
}

/** An assignment: target = value; only let mut targets are permitted. */
export interface AssignExpression {
  kind: "assign";
  target: Expression;
  value: Expression;
}

/** A call: the callee invoked with arguments. */
export interface CallExpression {
  kind: "call";
  callee: Expression;
  args: Expression[];
}

/** A member access: object.property. */
export interface MemberExpression {
  kind: "member";
  object: Expression;
  property: string;
}

interface Token {
  // ident | number | template | char | punct | eof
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

// Precedence tiers, loosest first.
const TIERS: string[][] = [
  ["||"],
  ["&&"],
  ["==", "!="],
  ["<", ">", "<=", ">="],
  ["+", "-"],
  ["*", "/", "%"],
];

interface ParseError {
  message: string;
}

// Internal parse results carry a ParseError; the exported boundary converts
// it to a TuffError. Nothing in this module throws.
type ParseResult<T> = Result<T, ParseError>;

function fail(message: string): ParseResult<never> {
  return { isOk: false, error: { message } };
}

function tokenize(source: string): ParseResult<Token[]> {
  let pos = 0;
  const tokens: Token[] = [];

  function skipWhitespace(): void {
    while (pos < source.length && /\s/.test(source[pos] as string)) {
      pos++;
    }
  }

  for (;;) {
    skipWhitespace();
    if (pos >= source.length) {
      tokens.push({ kind: "eof", text: "", offset: pos });
      return { isOk: true, value: tokens };
    }
    const offset = pos;
    const char = source[pos] as string;
    if (/[A-Za-z_]/.test(char)) {
      const start = pos;
      while (
        pos < source.length &&
        /[A-Za-z0-9_]/.test(source[pos] as string)
      ) {
        pos++;
      }
      tokens.push({ kind: "ident", text: source.slice(start, pos), offset });
    } else if (/[0-9]/.test(char)) {
      const start = pos;
      pos++;
      if (source[pos] === "." && /[0-9]/.test(source[pos + 1] ?? "")) {
        pos++;
        while (pos < source.length && /[0-9]/.test(source[pos] as string)) {
          pos++;
        }
      }
      tokens.push({
        kind: "number",
        text: source.slice(start, pos),
        offset,
      });
    } else if (char === "`") {
      pos++;
      const start = pos;
      while (pos < source.length && source[pos] !== "`") {
        pos++;
      }
      if (pos >= source.length) {
        return fail(
          `Unexpected character '\`' at offset ${offset}: the template literal is not closed`
        );
      }
      const text = source.slice(start, pos);
      pos++;
      tokens.push({ kind: "template", text: "`" + text + "`", offset });
    } else if (char === "'") {
      pos++;
      const start = pos;
      while (pos < source.length && source[pos] !== "'") {
        pos++;
      }
      if (pos >= source.length) {
        return fail(
          `Unexpected character ''' at offset ${offset}: the character literal is not closed`
        );
      }
      const charText = source.slice(start, pos);
      pos++;
      tokens.push({ kind: "char", text: charText, offset });
    } else {
      const punct = PUNCTUATION.find((p) => source.startsWith(p, pos));
      if (punct === undefined) {
        return fail(`Unexpected character '${char}' at offset ${offset}`);
      }
      pos += punct.length;
      tokens.push({ kind: "punct", text: punct, offset });
    }
  }
}

// The parser closes over its token list and position; the returned object
// exposes only the program entry point.
function createParser(tokens: Token[]) {
  let pos = 0;

  function peek(): Token {
    return tokens[pos] ?? { kind: "eof", text: "", offset: -1 };
  }

  function next(): Token {
    const token = peek();
    pos++;
    return token;
  }

  function atPunct(text: string): boolean {
    const token = peek();
    return token.kind === "punct" && token.text === text;
  }

  function describe(token: Token): string {
    if (token.kind === "eof") return "end of program";
    return `'${token.text}'`;
  }

  function expectPunct(text: string): ParseResult<Token> {
    const token = peek();
    if (!(token.kind === "punct" && token.text === text)) {
      return fail(
        `Expected '${text}' but found ${describe(token)} at offset ${token.offset}`
      );
    }
    return { isOk: true, value: next() };
  }

  function expectIdent(): ParseResult<Token> {
    const token = peek();
    if (token.kind !== "ident") {
      return fail(
        `Expected a variable name but found ${describe(token)} at offset ${token.offset}`
      );
    }
    return { isOk: true, value: next() };
  }

  // A statement ends with ';'. The semicolon may be omitted only when the
  // statement is the last in its block or program.
  function expectStatementEnd(): ParseResult<Token> {
    if (atPunct(";")) {
      return { isOk: true, value: next() };
    }
    const token = peek();
    if (
      token.kind === "eof" ||
      (token.kind === "punct" && token.text === "}")
    ) {
      return { isOk: true, value: token };
    }
    return fail(
      `Expected ';' but found ${describe(token)} at offset ${token.offset}`
    );
  }

  function parseStatement(): ParseResult<Statement> {
    const token = peek();
    if (token.kind === "ident" && token.text === "let") {
      return parseLet();
    }
    if (atPunct("{")) {
      return parseBlockStatement();
    }
    return parseExpressionStatement();
  }

  function parseLet(): ParseResult<Statement> {
    next(); // "let"
    let mutable = false;
    const maybeMut = peek();
    if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
      next();
      mutable = true;
    }
    const name = expectIdent();
    if (!name.isOk) return name;
    const equals = expectPunct("=");
    if (!equals.isOk) return equals;
    const init = parseExpression();
    if (!init.isOk) return init;
    const end = expectStatementEnd();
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

  function parseBlockStatement(): ParseResult<Statement> {
    const open = expectPunct("{");
    if (!open.isOk) return open;
    const statements = parseBlockStatements();
    if (!statements.isOk) return statements;
    return {
      isOk: true,
      value: { kind: "block", statements: statements.value },
    };
  }

  function parseBlockStatements(): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (!atPunct("}")) {
      if (peek().kind === "eof") {
        const token = peek();
        return fail(
          `Expected '}' but found end of program at offset ${token.offset}`
        );
      }
      const statement = parseStatement();
      if (!statement.isOk) return statement;
      statements.push(statement.value);
    }
    const close = expectPunct("}");
    if (!close.isOk) return close;
    return { isOk: true, value: statements };
  }

  function parseExpressionStatement(): ParseResult<Statement> {
    const expression = parseExpression();
    if (!expression.isOk) return expression;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: { kind: "expr", expression: expression.value },
    };
  }

  function parseExpression(): ParseResult<Expression> {
    const left = parseBinary(0);
    if (!left.isOk) return left;
    if (atPunct("=")) {
      next();
      const value = parseExpression();
      if (!value.isOk) return value;
      return {
        isOk: true,
        value: { kind: "assign", target: left.value, value: value.value },
      };
    }
    return left;
  }

  function parseBinary(tier: number): ParseResult<Expression> {
    const operators = TIERS[tier];
    if (operators === undefined) return parseUnary();
    let left = parseBinary(tier + 1);
    if (!left.isOk) return left;
    while (operators.includes(peek().kind === "punct" ? peek().text : "")) {
      const op = next().text;
      const right = parseBinary(tier + 1);
      if (!right.isOk) return right;
      left = {
        isOk: true,
        value: {
          kind: "binary",
          op: op,
          left: left.value,
          right: right.value,
        },
      };
    }
    return left;
  }

  function parseUnary(): ParseResult<Expression> {
    if (atPunct("&")) {
      next();
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return { isOk: true, value: { kind: "borrow", operand: operand.value } };
    }
    if (atPunct("*")) {
      next();
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return { isOk: true, value: { kind: "deref", operand: operand.value } };
    }
    return parsePostfix();
  }

  function parsePostfix(): ParseResult<Expression> {
    let expression = parsePrimary();
    if (!expression.isOk) return expression;
    for (;;) {
      if (atPunct(".")) {
        next();
        const property = expectIdent();
        if (!property.isOk) return property;
        expression = {
          isOk: true,
          value: {
            kind: "member",
            object: expression.value,
            property: property.value.text,
          },
        };
      } else if (atPunct("(")) {
        next();
        const args: Expression[] = [];
        if (!atPunct(")")) {
          for (;;) {
            const arg = parseExpression();
            if (!arg.isOk) return arg;
            args.push(arg.value);
            if (!atPunct(",")) break;
            next();
          }
        }
        const close = expectPunct(")");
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

  function parsePrimary(): ParseResult<Expression> {
    const token = peek();
    if (token.kind === "number") {
      next();
      return { isOk: true, value: { kind: "number", text: token.text } };
    }
    if (token.kind === "template") {
      next();
      return { isOk: true, value: { kind: "template", text: token.text } };
    }
    if (token.kind === "char") {
      next();
      if (token.text.length !== 1) {
        return fail(
          `Expected a single character inside the character literal at offset ${token.offset}, but found '${token.text}'`
        );
      }
      return { isOk: true, value: { kind: "character", char: token.text } };
    }
    if (token.kind === "ident") {
      next();
      if (token.text === "true" || token.text === "false") {
        return { isOk: true, value: { kind: "boolean", text: token.text } };
      }
      return { isOk: true, value: { kind: "identifier", name: token.text } };
    }
    if (atPunct("(")) {
      next();
      const expression = parseExpression();
      if (!expression.isOk) return expression;
      const close = expectPunct(")");
      if (!close.isOk) return close;
      return expression;
    }
    if (atPunct("{")) {
      next();
      const statements = parseBlockStatements();
      if (!statements.isOk) return statements;
      return {
        isOk: true,
        value: { kind: "blockExpr", statements: statements.value },
      };
    }
    return fail(
      `Expected an expression but found ${describe(token)} at offset ${token.offset}`
    );
  }

  function parseProgram(): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (peek().kind !== "eof") {
      const statement = parseStatement();
      if (!statement.isOk) return statement;
      statements.push(statement.value);
    }
    return { isOk: true, value: statements };
  }

  return { parseProgram };
}

/**
 * Parses Tuff source text into statements.
 * @param tuffSource - the program text to parse
 * @returns the parsed statements, or a parse error
 */
export function parseTuff(tuffSource: string): Result<Statement[], Error> {
  try {
    const lexed = tokenize(tuffSource);
    if (!lexed.isOk) return parseError(lexed.error.message, tuffSource);
    const parsed = createParser(lexed.value).parseProgram();
    if (!parsed.isOk) return parseError(parsed.error.message, tuffSource);
    return { isOk: true, value: parsed.value };
  } catch (e) {
    // Nothing in this module throws; a runtime exception (e.g. stack
    // overflow on deeply nested input) is converted here.
    return parseError(String(e), tuffSource);
  }
}

function parseError(
  message: string,
  tuffSource: string
): Result<never, Error> {
  return err({
    kind: "compile",
    message: `The Tuff program failed to parse: ${message}`,
    context: `parseTuff parsing the Tuff program: ${tuffSource}`,
    purpose: "A Tuff program must be written in valid Tuff syntax",
    fix: "Fix the Tuff program's syntax at the reported location",
  });
}