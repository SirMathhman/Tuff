import type { Error, Result } from "../types.ts";
import { err } from "../types.ts";
import type {
  ArrayType,
  BaseType,
  CaseClause,
  Expression,
  FnType,
  GlobalRefType,
  IntTypeName,
  LiteralType,
  MatchPattern,
  MutRefType,
  NumberLiteral,
  Parameter,
  PinnedStringType,
  RefPointee,
  SharedRefType,
  Statement,
  StructField,
  StructLiteralField,
  StructPattern,
  StructPatternField,
} from "./ast.ts";
import { intRange, TYPE_NAMES } from "./kinds.ts";
import type { ParseResult, Token } from "./lexer.ts";
import { fail, tokenize } from "./lexer.ts";
import { joinPath } from "./namespace.ts";

// Precedence tiers, loosest first.
const TIERS: string[][] = [
  ["||"],
  ["&&"],
  ["==", "!="],
  ["<", ">", "<=", ">=", "is"],
  ["+", "-"],
  ["*", "/", "%"],
];

// The compound-assignment operators. Each desugars to plain assignment
// with the base operator applied to the target and the assigned value:
// x op= v is the same AST as x = x op v.
const COMPOUND_OPS = ["+=", "-=", "*=", "/=", "%="];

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

  // A statement ends with ';'. The semicolon may be omitted when the
  // statement is the last in its block or program, or when it ends with a
  // closing brace — the same freedom block statements already have.
  function expectStatementEnd(): ParseResult<Token> {
    if (atPunct(";")) {
      return { isOk: true, value: next() };
    }
    const token = peek();
    if (
      token.kind === "eof" ||
      token.kind === "punct" && token.text === "}"
    ) {
      return { isOk: true, value: token };
    }
    const previous = tokens[pos - 1];
    if (
      previous !== undefined &&
      previous.kind === "punct" &&
      previous.text === "}"
    ) {
      return { isOk: true, value: token };
    }
    return fail(
      `Expected ';' but found ${describe(token)} at offset ${token.offset}`
    );
  }

  // The statement-list parser. allowOut opens the `out` keyword: only a
  // function body's statement list passes it true, and there `out` is
  // consumed only when it directly precedes `let` or `fn` — elsewhere, or
  // before anything other than those, it is a plain identifier like any
  // other keyword-shaped name. allowNamespace opens the `namespace`
  // keyword: only the program's top-level statement list passes it true,
  // and there `namespace` is consumed only in the declaration's shape —
  // a name followed by '{' — and stays a plain identifier elsewhere.
  function parseStatement(
    allowOut: boolean,
    allowNamespace: boolean
  ): ParseResult<Statement> {
    const token = peek();
    if (token.kind === "ident" && token.text === "let") {
      return parseLet(false);
    }
    if (allowOut && token.kind === "ident" && token.text === "out") {
      const following = tokens[pos + 1];
      if (following !== undefined && following.kind === "ident") {
        if (following.text === "let") return parseLet(true);
        if (following.text === "fn") return parseFunction(true);
      }
    }
    if (token.kind === "ident" && token.text === "fn") {
      return parseFunction(false);
    }
    if (token.kind === "ident" && token.text === "while") {
      return parseWhile();
    }
    if (token.kind === "ident" && token.text === "struct") {
      return parseStruct();
    }
    if (token.kind === "ident" && token.text === "type") {
      return parseTypeAlias();
    }
    if (token.kind === "ident" && token.text === "namespace") {
      // The keyword is consumed only in the declaration's shape — a name
      // followed by '{' — and stays a plain identifier elsewhere. The
      // shape outside the positions that admit a namespace declaration
      // is the defect the message names, not the fall-through's cryptic
      // statement-end complaint.
      const nameToken = tokens[pos + 1];
      const brace = tokens[pos + 2];
      if (
        nameToken !== undefined &&
        nameToken.kind === "ident" &&
        brace !== undefined &&
        brace.kind === "punct" &&
        brace.text === "{"
      ) {
        if (!allowNamespace) {
          return fail(
            `The 'namespace' keyword at offset ${token.offset} declares a namespace at the program's top level or inside another namespace; move the declaration there`
          );
        }
        return parseNamespace([]);
      }
    }
    if (token.kind === "ident" && token.text === "object") {
      // The keyword is consumed only in the declaration's shape — a name
      // followed by '{' — and stays a plain identifier everywhere else,
      // like every contextual keyword. Every statement position admits
      // the declaration; no position flag opens it.
      const nameToken = tokens[pos + 1];
      const brace = tokens[pos + 2];
      if (
        nameToken !== undefined &&
        nameToken.kind === "ident" &&
        brace !== undefined &&
        brace.kind === "punct" &&
        brace.text === "{"
      ) {
        return parseObject();
      }
    }
    if (atPunct("{")) {
      return parseBlockStatement();
    }
    return parseExpressionStatement();
  }

  // A namespace declaration: namespace Name { declarations }. The keyword
  // is an identifier token; the statement dispatch consumes it only in the
  // declaration's shape — a name followed by '{'. The body holds struct,
  // type alias, fn, nested namespace, and object declarations, and
  // nothing else: no let, no expression statement. parentPath is the
  // path segments the namespace stands under — empty at the program's
  // top level, a parent's own path when nested — and the namespace's own
  // path is those segments joined to its name; every declaration the
  // body holds is stamped with the path and a qualified name joined to
  // it, so a body's struct, alias, fn, and object carry qualified names.
  // The declaration contributes no value and registers nothing at
  // runtime.
  function parseNamespace(parentPath: string[]): ParseResult<Statement> {
    next(); // "namespace"
    const name = expectIdent();
    if (!name.isOk) return name;
    const ownPath = [...parentPath, name.value.text];
    const open = expectPunct("{");
    if (!open.isOk) return open;
    const declarations = parseNamespaceBody(ownPath);
    if (!declarations.isOk) return declarations;
    const close = expectPunct("}");
    if (!close.isOk) return close;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "namespace",
        name: joinPath(ownPath),
        declarations: declarations.value,
      },
    };
  }

  // An object declaration: object Name { declarations } — the
  // singleton. The keyword is an identifier token; the statement
  // dispatch consumes it only in the declaration's shape — a name
  // followed by '{' — and every statement position admits it. The body
  // holds the declarations a function body's statement list holds, out
  // included: an out let or out fn is a record member, and the rest are
  // the object's private declarations its members closure-read. The
  // body's declarations stand in the object's own scope, and the
  // object's name binds to the record of its out members.
  function parseObject(): ParseResult<Statement> {
    next(); // "object"
    const name = expectIdent();
    if (!name.isOk) return name;
    const open = expectPunct("{");
    if (!open.isOk) return open;
    const declarations = parseBlockStatements(true);
    if (!declarations.isOk) return declarations;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "object",
        name: name.value.text,
        namespacePath: [],
        out: false,
        declarations: declarations.value,
      },
    };
  }

  // A namespace body's declaration list, up to and including the closing
  // brace: struct, type alias, fn, namespace, and object declarations,
  // each ending with ';' — omittable before the closing brace or after
  // another declaration's closing brace, as every declaration's end is.
  // Every declaration the body holds is stamped with the namespace's path
  // segments and its own name joined to that path. `out` marks a
  // declaration exported from the namespace; it is consumed only when it
  // directly precedes struct, type, fn, or object, and a declaration
  // written without it stays private to the namespace's body.
  function parseNamespaceBody(
    namespacePath: string[]
  ): ParseResult<Statement[]> {
    const declarations: Statement[] = [];
    while (!atPunct("}")) {
      if (peek().kind === "eof") {
        const token = peek();
        return fail(
          `Expected '}' but found end of program at offset ${token.offset}`
        );
      }
      let exported = false;
      const maybeOut = peek();
      if (maybeOut.kind === "ident" && maybeOut.text === "out") {
        const following = tokens[pos + 1];
        if (
          following !== undefined &&
          following.kind === "ident" &&
          (following.text === "struct" ||
            following.text === "type" ||
            following.text === "fn" ||
            following.text === "object")
        ) {
          exported = true;
          next(); // "out"
        }
      }
      const token = peek();
      let declaration: ParseResult<Statement>;
      if (token.kind === "ident" && token.text === "struct") {
        declaration = parseStruct();
      } else if (token.kind === "ident" && token.text === "type") {
        declaration = parseTypeAlias();
      } else if (token.kind === "ident" && token.text === "fn") {
        declaration = parseFunction(false);
      } else if (token.kind === "ident" && token.text === "namespace") {
        declaration = parseNamespace(namespacePath);
      } else if (token.kind === "ident" && token.text === "object") {
        declaration = parseObject();
      } else {
        return fail(
          `Expected a struct, type alias, fn, namespace, or object declaration but found ${describe(token)} at offset ${token.offset}`
        );
      }
      if (!declaration.isOk) return declaration;
      const value = declaration.value;
      if (
        value.kind === "struct" ||
        value.kind === "typeAlias" ||
        value.kind === "fn" ||
        value.kind === "object"
      ) {
        value.namespacePath = [...namespacePath];
        value.name = joinPath([...namespacePath, value.name]);
        if (exported) value.out = true;
      }
      declarations.push(value);
    }
    return { isOk: true, value: declarations };
  }

  // A struct declaration: struct Name { [mut] field : Type, ... }. The
  // keyword is an identifier token; fields are an optional mut, a name,
  // ':', and a type, separated by commas. A field declared mut is
  // assignable through a struct value held by a let mut variable. A type
  // parameter list may stand between the name and the field list, as a
  // function's stands between its name and its parameters. Struct names
  // are program-wide and hoisted, like function names, so the declaration
  // contributes no value and registers nothing at runtime.
  function parseStruct(): ParseResult<Statement> {
    next(); // "struct"
    const name = expectIdent();
    if (!name.isOk) return name;
    // A type parameter list between the name and the field list:
    // struct Box<T> { ... }. The names are types inside this declaration's
    // field annotations, and every literal instantiates them — from its
    // own type arguments or by inference from its field initializers.
    const typeParams: string[] = [];
    if (atPunct("<")) {
      next(); // "<"
      for (;;) {
        const typeParam = expectIdent();
        if (!typeParam.isOk) return typeParam;
        typeParams.push(typeParam.value.text);
        if (!atPunct(",")) break;
        next();
      }
      const closeTypeParams = expectPunct(">");
      if (!closeTypeParams.isOk) return closeTypeParams;
    }
    const open = expectPunct("{");
    if (!open.isOk) return open;
    const fields: StructField[] = [];
    if (!atPunct("}")) {
      for (;;) {
        // `mut` is an identifier token, so it is consumed here only when
        // it directly precedes the field name; a field named mut then
        // fails like any other keyword-shaped name.
        let mutable = false;
        const maybeMut = peek();
        if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
          next();
          mutable = true;
        }
        const fieldName = expectIdent();
        if (!fieldName.isOk) return fieldName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const fieldType = parseType();
        if (!fieldType.isOk) return fieldType;
        fields.push({
          name: fieldName.value.text,
          type: fieldType.value,
          mutable: mutable,
        });
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct("}");
    if (!close.isOk) return close;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "struct",
        name: name.value.text,
        namespacePath: [],
        typeParams: typeParams,
        fields: fields,
        out: false,
      },
    };
  }

  // A type alias declaration: type Name<T> = Type. The keyword is an
  // identifier token; the target takes the same type grammar annotations
  // use. A type parameter list stands between the name and the equals —
  // the names are types inside the target, and every use instantiates
  // them. Alias names are program-wide and hoisted, like struct names: a
  // resolution pass substitutes every use with the target type before
  // checking, so the declaration contributes no value and registers
  // nothing at runtime.
  function parseTypeAlias(): ParseResult<Statement> {
    next(); // "type"
    const name = expectIdent();
    if (!name.isOk) return name;
    // A type parameter list between the name and the equals: type
    // Option<T> = Some<T>. The names are types inside the target, and
    // every use supplies one type argument per name when the resolution
    // pass resolves the target.
    const typeParams: string[] = [];
    if (atPunct("<")) {
      next(); // "<"
      for (;;) {
        const typeParam = expectIdent();
        if (!typeParam.isOk) return typeParam;
        typeParams.push(typeParam.value.text);
        if (!atPunct(",")) break;
        next();
      }
      const closeTypeParams = expectPunct(">");
      if (!closeTypeParams.isOk) return closeTypeParams;
    }
    const equals = expectPunct("=");
    if (!equals.isOk) return equals;
    const target = parseType();
    if (!target.isOk) return target;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "typeAlias",
        name: name.value.text,
        namespacePath: [],
        typeParams: typeParams,
        target: target.value,
        out: false,
      },
    };
  }

  // A function declaration: fn name(param : Type, ...) : ReturnType => body;
  // The body is an expression — a block expression is already an expression,
  // so `=> { ... }` parses as one. Parameters and the return type take the
  // same type grammar the is operator and let annotations use — with one
  // exception: the return annotation also admits Void, the no-value
  // promise, special-cased at the annotation site. The return type is
  // optional; when it is omitted the declaration's returnType is
  // undefined and the checker infers a type from the body. The out flag
  // comes from the statement dispatch, as in parseLet: the dispatch
  // consumes `out` only where the flag is open and `fn` follows.
  function parseFunction(out: boolean): ParseResult<Statement> {
    if (out) next(); // "out"
    next(); // "fn"
    const name = expectIdent();
    if (!name.isOk) return name;
    // A type parameter list between the name and the parameter list:
    // fn pass<T>(...). The names are types inside this declaration's
    // annotations, and every call instantiates them — from its own
    // type arguments or by inference from its arguments.
    const typeParams: string[] = [];
    if (atPunct("<")) {
      next(); // "<"
      for (;;) {
        const typeParam = expectIdent();
        if (!typeParam.isOk) return typeParam;
        typeParams.push(typeParam.value.text);
        if (!atPunct(",")) break;
        next();
      }
      const closeTypeParams = expectPunct(">");
      if (!closeTypeParams.isOk) return closeTypeParams;
    }
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const params: Parameter[] = [];
    if (!atPunct(")")) {
      for (;;) {
        const paramName = expectIdent();
        if (!paramName.isOk) return paramName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const paramType = parseType();
        if (!paramType.isOk) return paramType;
        params.push({ name: paramName.value.text, type: paramType.value });
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct(")");
    if (!close.isOk) return close;
    let returnType: BaseType | FnType | undefined;
    if (atPunct(":")) {
      next(); // ":"
      // Void is special-cased at the one position that admits it — the
      // return annotation — and stays out of TYPE_NAMES, so every other
      // type position keeps reading the name as an ordinary identifier:
      // a struct name the tables resolve, or the unknown-struct error.
      const annotation = peek();
      if (annotation.kind === "ident" && annotation.text === "Void") {
        next();
        returnType = "Void";
      } else {
        const parsed = parseType();
        if (!parsed.isOk) return parsed;
        returnType = parsed.value;
      }
    }
    const arrow = expectPunct("=>");
    if (!arrow.isOk) return arrow;
    // The function body block is the one statement list that admits
    // `out let`: a body starting with `{` parses as the block expression
    // directly, with the keyword open. Any other body shape goes through
    // the expression grammar, where `out` stays a plain identifier — a
    // parenthesized block body is therefore not a function body for this
    // purpose.
    let body: ParseResult<Expression>;
    if (atPunct("{")) {
      next(); // "{"
      const statements = parseBlockStatements(true);
      if (!statements.isOk) return statements;
      body = {
        isOk: true,
        value: { kind: "blockExpr", statements: statements.value },
      };
    } else {
      body = parseExpression();
    }
    if (!body.isOk) return body;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "fn",
        name: name.value.text,
        namespacePath: [],
        typeParams: typeParams,
        params: params,
        returnType: returnType,
        body: body.value,
        out: out,
        viewNames: undefined,
      },
    };
  }

  // A let binding: `let [mut] name [: Type] [= init]`. The out flag comes
  // from the statement dispatch — parseStatement consumes the `out`
  // keyword only where the flag is open and `let` follows, then calls
  // here with it set; the parser consumes the two keywords itself. The
  // initializer is optional: a declaration written without one must
  // state its type, and the unannotated form is rejected here.
  function parseLet(out: boolean): ParseResult<Statement> {
    if (out) next(); // "out"
    next(); // "let"
    let mutable = false;
    const maybeMut = peek();
    if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
      next();
      mutable = true;
    }
    const name = expectIdent();
    if (!name.isOk) return name;
    // An optional type annotation: let x : U8 = 100U8;
    let annotation: BaseType | FnType | undefined;
    if (atPunct(":")) {
      next();
      const parsed = parseType();
      if (!parsed.isOk) return parsed;
      annotation = parsed.value;
    }
    let init: Expression | undefined;
    if (atPunct("=")) {
      next();
      const parsedInit = parseExpression();
      if (!parsedInit.isOk) return parsedInit;
      init = parsedInit.value;
    } else if (annotation === undefined) {
      // A declaration written without an initializer holds no value:
      // its type cannot be inferred from an initializer that does not
      // exist, so the form without both is rejected.
      return fail(
        `The 'let' declaration '${name.value.text}' at offset ${name.value.offset} states neither a type nor an initializer: a declaration written without an initializer holds no value, so its type cannot be inferred — state the type with ': Type', or write an initializer`
      );
    }
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: {
        kind: "let",
        name: name.value.text,
        init: init,
        mutable: mutable,
        type: annotation,
        out: out,
      },
    };
  }

  function parseBlockStatement(): ParseResult<Statement> {
    const open = expectPunct("{");
    if (!open.isOk) return open;
    const statements = parseBlockStatements(false);
    if (!statements.isOk) return statements;
    return {
      isOk: true,
      value: { kind: "block", statements: statements.value },
    };
  }

  // A while loop: a parenthesized condition and a single-statement body.
  // The keyword is an identifier token; the loop contributes no value.
  function parseWhile(): ParseResult<Statement> {
    next(); // "while"
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const condition = parseExpression();
    if (!condition.isOk) return condition;
    const close = expectPunct(")");
    if (!close.isOk) return close;
    const body = parseStatement(false, false);
    if (!body.isOk) return body;
    return {
      isOk: true,
      value: { kind: "while", condition: condition.value, body: body.value },
    };
  }

  // A statement list up to and including the closing brace. allowOut is
  // the statement dispatch's keyword flag, passed straight through; only
  // a function body's list opens it.
  function parseBlockStatements(allowOut: boolean): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (!atPunct("}")) {
      if (peek().kind === "eof") {
        const token = peek();
        return fail(
          `Expected '}' but found end of program at offset ${token.offset}`
        );
      }
      const statement = parseStatement(allowOut, false);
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
    const token = peek();
    if (
      token.kind === "punct" &&
      (token.text === "=" || COMPOUND_OPS.includes(token.text))
    ) {
      next();
      const value = parseExpression();
      if (!value.isOk) return value;
      if (token.text === "=") {
        return {
          isOk: true,
          value: { kind: "assign", target: left.value, value: value.value },
        };
      }
      // A compound assignment desugars to plain assignment with the base
      // operator applied: x += 2 is the same AST as x = x + 2. The target
      // node is shared between the two positions; the AST is immutable,
      // and the checker only mutates its own bindings.
      return {
        isOk: true,
        value: {
          kind: "assign",
          target: left.value,
          value: {
            kind: "binary",
            op: token.text.slice(0, -1),
            left: left.value,
            right: value.value,
          },
        },
      };
    }
    return left;
  }

  function parseBinary(tier: number): ParseResult<Expression> {
    const operators = TIERS[tier];
    if (operators === undefined) return parseUnary();
    let left = parseBinary(tier + 1);
    if (!left.isOk) return left;
    for (;;) {
      const token = peek();
      // "is" is an identifier token that acts as an operator only in the
      // tier whose operator list contains it (the comparison tier).
      const text =
        token.kind === "punct"
          ? token.text
          : token.kind === "ident" && token.text === "is"
            ? "is"
            : "";
      if (!operators.includes(text)) return left;
      next();
      if (text === "is") {
        // is takes a type on its right — a type name or an array type —
        // not an expression. A union is no target: is decides by a
        // single type form, so the parse rejects one here rather than
        // letting the checker or emitter meet a form it does not decide.
        const typeExpr = parseType();
        if (!typeExpr.isOk) return typeExpr;
        if (
          typeof typeExpr.value !== "string" &&
          typeExpr.value.kind === "unionType"
        ) {
          return fail(
            "The is-check's type is a single type form, not a union — is decides by one type, so 'x is A | B' leaves the verdict undefined; check one member at a time, or name the struct a union alias stands for"
          );
        }
        // A struct pattern may stand after the target: `temp is
        // Some<I32> { value : foo }` binds foo to the field. The grammar
        // admits a pattern wherever an is-check is written — the checker
        // rejects one everywhere but an if condition's entire is-check —
        // so the brace's grammar needs no position sense here.
        let pattern: StructPattern | undefined;
        if (atPunct("{")) {
          const parsedPattern = parseStructPattern("is-pattern");
          if (!parsedPattern.isOk) return parsedPattern;
          pattern = parsedPattern.value;
        }
        left = {
          isOk: true,
          value: {
            kind: "is",
            operand: left.value,
            type: typeExpr.value,
            exposure: false,
            pattern: pattern,
          },
        };
        continue;
      }
      const right = parseBinary(tier + 1);
      if (!right.isOk) return right;
      left = {
        isOk: true,
        value: {
          kind: "binary",
          op: text,
          left: left.value,
          right: right.value,
        },
      };
    }
  }

  function parseUnary(): ParseResult<Expression> {
    if (atPunct("&")) {
      next();
      let mutable = false;
      const maybeMut = peek();
      if (maybeMut.kind === "ident" && maybeMut.text === "mut") {
        next();
        mutable = true;
      }
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return {
        isOk: true,
        value: { kind: "borrow", operand: operand.value, mutable: mutable },
      };
    }
    if (atPunct("*")) {
      next();
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return { isOk: true, value: { kind: "deref", operand: operand.value } };
    }
    if (atPunct("-") || atPunct("+") || atPunct("!")) {
      const op = next().text;
      const operand = parseUnary();
      if (!operand.isOk) return operand;
      return {
        isOk: true,
        value: { kind: "unary", op: op, operand: operand.value },
      };
    }
    return parsePostfix();
  }

  function parsePostfix(): ParseResult<Expression> {
    let expression = parsePrimary();
    if (!expression.isOk) return expression;
    // The type arguments a committed '<' branch parsed for the call
    // that must follow: the scan only commits when '>' is followed by
    // '(', so the next loop iteration is that call.
    let pendingTypeArgs: BaseType[] | undefined;
    for (;;) {
      if (atPunct(".")) {
        next();
        const property = expectIdent();
        if (!property.isOk) return property;
        // global.this is the explicit global scope reference: a member
        // whose object is the name global and whose property is this
        // desugars to the global view identifier — a name-"this"
        // identifier flagged global. Every check that special-cases the
        // view sees the view it names, and the flag keeps the
        // transparent prefix below from desugaring later members away:
        // global.this.x reads the view's x live, never a closure's.
        // global is contextual like out — an ordinary identifier
        // everywhere the form does not apply.
        if (
          expression.value.kind === "identifier" &&
          expression.value.name === "global" &&
          property.value.text === "this"
        ) {
          expression = {
            isOk: true,
            value: { kind: "identifier", name: "this", global: true },
          };
        } else if (
          expression.value.kind === "identifier" &&
          expression.value.name === "this" &&
          expression.value.global !== true
        ) {
          // this is a transparent scope prefix: this.x is exactly x, so
          // a member whose object is the name this desugars to the plain
          // identifier. Every rule downstream — name resolution,
          // mutability, compound assignment, borrow, deref, tags, the
          // string and struct member rules — then sees the identifier
          // the prefix would have wrapped, and bare this stays the
          // undefined name it always was.
          expression = {
            isOk: true,
            value: { kind: "identifier", name: property.value.text },
          };
        } else if (
          expression.value.kind === "identifier" &&
          expression.value.name !== "this" &&
          property.value.text === "this"
        ) {
          // X.this is the named function's view: the checker resolves
          // the name to the declaration it names. An identifier named
          // this never reaches here — the branches above own that name —
          // so the form only ever carries a candidate declaration name.
          expression = {
            isOk: true,
            value: {
              kind: "namedView",
              name: expression.value.name,
              viewOf: undefined,
            },
          };
        } else {
          expression = {
            isOk: true,
            value: {
              kind: "member",
              object: expression.value,
              property: property.value.text,
            },
          };
        }
      } else if (atPunct("<")) {
        // '<' starts a type-argument list only when the list closes
        // with '>' immediately followed by '(' — the generic call's
        // shape. Any other reading leaves '<' the comparison operator:
        // the position is restored and the expression ends here, so
        // the binary tier parses the operator.
        const save = pos;
        const scanned = scanTypeArgs("(");
        if (!scanned.isOk) {
          pos = save;
          return expression;
        }
        pendingTypeArgs = scanned.value;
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
          value: {
            kind: "call",
            callee: expression.value,
            typeArgs: pendingTypeArgs,
            args: args,
          },
        };
        pendingTypeArgs = undefined;
      } else if (atPunct("[")) {
        next();
        const index = parseExpression();
        if (!index.isOk) return index;
        const close = expectPunct("]");
        if (!close.isOk) return close;
        expression = {
          isOk: true,
          value: {
            kind: "index",
            object: expression.value,
            index: index.value,
          },
        };
      } else {
        return expression;
      }
    }
  }

  // The speculative type-argument list: '<' type (',' type)* '>' with
  // the caller's follow token immediately after — '(' for a generic
  // call's shape, '{' for a generic struct literal's — or no follow
  // token at all in type position, where '<' has no comparison to be.
  // The caller restores pos on failure and reads the operator as a
  // comparison; a failure's message never surfaces, because '<' is one
  // until the list's shape proves otherwise.
  function scanTypeArgs(follow?: string): ParseResult<BaseType[]> {
    next(); // "<"
    const typeArgs: BaseType[] = [];
    for (;;) {
      // The base grammar alone: a type argument is a type name — an
      // array or reference type parses here and the checker rejects it
      // as no instantiation, while a function type is no type argument
      // shape at all and the scan fails back to the comparison.
      const type = parseBaseType();
      if (!type.isOk) return type;
      typeArgs.push(type.value);
      if (!atPunct(",")) break;
      next();
    }
    const close = expectPunct(">");
    if (!close.isOk) return close;
    if (follow !== undefined && !atPunct(follow)) {
      return fail(`Type arguments must be followed by '${follow}'`);
    }
    return { isOk: true, value: typeArgs };
  }

  // A numeric literal token: an attached type suffix is validated against
  // its type's range and stripped — at runtime every number is plain, so
  // the suffix carries compile-time information only. Patterns share this
  // helper, so a suffixed literal in a case is the plain number it names.
  function parseNumber(): ParseResult<NumberLiteral> {
    const token = next();
    const literal = /^(\d+(?:\.\d+)?)([A-Za-z_][A-Za-z0-9_]*)?$/.exec(
      token.text
    );
    if (literal === null) {
      return fail(
        `Expected a numeric literal but found '${token.text}' at offset ${token.offset}`
      );
    }
    const text = literal[1] as string;
    const suffix = literal[2];
    if (suffix !== undefined) {
      const range = intRange(suffix);
      if (range === undefined) {
        return fail(
          `The numeric literal '${token.text}' has an unknown type suffix '${suffix}' at offset ${token.offset}`
        );
      }
      const value = Number(text);
      const [min, max] = range;
      if (!Number.isInteger(value) || value < min || value > max) {
        return fail(
          `The numeric literal '${token.text}' does not fit type ${suffix}: ${suffix} values are integers from ${min} to ${max} at offset ${token.offset}`
        );
      }
      return {
        isOk: true,
        value: { kind: "number", text: text, tag: suffix as IntTypeName },
      };
    }
    // A plain integer literal carries the generic Int tag; a float is
    // untagged until a float type exists.
    return {
      isOk: true,
      value: {
        kind: "number",
        text: text,
        tag: text.includes(".") ? undefined : "Int",
      },
    };
  }

  function parsePrimary(): ParseResult<Expression> {
    const token = peek();
    if (token.kind === "number") {
      return parseNumber();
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
    if (token.kind === "string") {
      next();
      return { isOk: true, value: { kind: "string", text: token.text } };
    }
    if (token.kind === "ident") {
      if (token.text === "if") {
        return parseIf();
      }
      if (token.text === "match") {
        return parseMatch();
      }
      next();
      if (token.text === "true" || token.text === "false") {
        return { isOk: true, value: { kind: "boolean", text: token.text } };
      }
      // A qualified name — ident :: ident — names a struct inside a
      // namespace: the path's segments join through the namespace module
      // into the one name the tables key, and the braces that follow make
      // it a struct literal, the angle list a generic struct literal's. A
      // path no brace or angle list follows stands as an identifier — a
      // namespaced fn's path — and the postfix tier still parses the
      // call's '(' or the comparison '<' that follows it.
      if (atPunct("::")) {
        const segments = [token.text];
        while (atPunct("::")) {
          next(); // "::"
          const segment = expectIdent();
          if (!segment.isOk) return segment;
          segments.push(segment.value.text);
        }
        const path = joinPath(segments);
        if (atPunct("{")) {
          return parseStructLiteral(path);
        }
        if (atPunct("<")) {
          const save = pos;
          const scanned = scanTypeArgs("{");
          if (scanned.isOk) {
            return parseStructLiteral(path, scanned.value);
          }
          pos = save;
        }
        return { isOk: true, value: { kind: "identifier", name: path } };
      }
      // An identifier followed by '{' is a struct literal: the name names
      // a struct declaration, and the braces hold its field initializers.
      // The checker resolves the name against the program's structs.
      if (atPunct("{")) {
        return parseStructLiteral(token.text);
      }
      // An identifier followed by '<' starts a type-argument list only
      // when the list closes with '>' immediately followed by '{' — the
      // generic struct literal's shape. Any other reading leaves '<' the
      // comparison operator: the position is restored and the identifier
      // stands, so the postfix tier still sees the comparison's operands.
      if (atPunct("<")) {
        const save = pos;
        const scanned = scanTypeArgs("{");
        if (scanned.isOk) {
          return parseStructLiteral(token.text, scanned.value);
        }
        pos = save;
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
      const statements = parseBlockStatements(false);
      if (!statements.isOk) return statements;
      return {
        isOk: true,
        value: { kind: "blockExpr", statements: statements.value },
      };
    }
    if (atPunct("[")) {
      next();
      const elements: Expression[] = [];
      if (!atPunct("]")) {
        for (;;) {
          const element = parseExpression();
          if (!element.isOk) return element;
          elements.push(element.value);
          if (!atPunct(",")) break;
          next();
        }
      }
      const close = expectPunct("]");
      if (!close.isOk) return close;
      return { isOk: true, value: { kind: "array", elements: elements } };
    }
    return fail(
      `Expected an expression but found ${describe(token)} at offset ${token.offset}`
    );
  }

  // A struct literal: Name { field : value, ... }, optionally with a
  // type-argument list between the name and the braces — Name<T> { ... }.
  // The braces hold one initializer per field — a field name, ':', and
  // its value — separated by commas; the checker verifies the name, the
  // type arguments, and the field list against the struct declaration.
  function parseStructLiteral(
    name: string,
    typeArgs?: BaseType[]
  ): ParseResult<Expression> {
    next(); // "{"
    const fields: StructLiteralField[] = [];
    if (!atPunct("}")) {
      for (;;) {
        const fieldName = expectIdent();
        if (!fieldName.isOk) return fieldName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const value = parseExpression();
        if (!value.isOk) return value;
        fields.push({ name: fieldName.value.text, value: value.value });
        // A semicolon before the closing brace is optional — the freedom
        // statements already have — trailing alone: the field separator
        // stays the comma, and a semicolon the brace does not follow is
        // put back for the closing-brace check to report.
        if (atPunct(";")) {
          const save = pos;
          next();
          if (!atPunct("}")) pos = save;
        }
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct("}");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: {
        kind: "structLiteral",
        name: name,
        typeArgs: typeArgs,
        fields: fields,
      },
    };
  }

  // An if expression: if (condition) then else alternative. The keyword
  // is an identifier token; the condition is parenthesized, and else is
  // required because Tuff has no unit value.
  function parseIf(): ParseResult<Expression> {
    next(); // "if"
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const condition = parseExpression();
    if (!condition.isOk) return condition;
    const close = expectPunct(")");
    if (!close.isOk) return close;
    const then = parseExpression();
    if (!then.isOk) return then;
    const elseToken = peek();
    if (!(elseToken.kind === "ident" && elseToken.text === "else")) {
      return fail(
        `Expected 'else' but found ${describe(elseToken)} at offset ${elseToken.offset}`
      );
    }
    next();
    const alternative = parseExpression();
    if (!alternative.isOk) return alternative;
    return {
      isOk: true,
      value: {
        kind: "if",
        condition: condition.value,
        then: then.value,
        alternative: alternative.value,
      },
    };
  }

  // A match expression: match (scrutinee) { case pattern => body; ... }.
  // The keyword is an identifier token; at least one case is required,
  // and every case body is terminated with ';'.
  function parseMatch(): ParseResult<Expression> {
    next(); // "match"
    const open = expectPunct("(");
    if (!open.isOk) return open;
    const scrutinee = parseExpression();
    if (!scrutinee.isOk) return scrutinee;
    const closeParen = expectPunct(")");
    if (!closeParen.isOk) return closeParen;
    const openBrace = expectPunct("{");
    if (!openBrace.isOk) return openBrace;
    const cases: CaseClause[] = [];
    const first = parseCase();
    if (!first.isOk) return first;
    cases.push(first.value);
    while (!atPunct("}")) {
      const clause = parseCase();
      if (!clause.isOk) return clause;
      cases.push(clause.value);
    }
    const closeBrace = expectPunct("}");
    if (!closeBrace.isOk) return closeBrace;
    return {
      isOk: true,
      value: { kind: "match", scrutinee: scrutinee.value, cases: cases },
    };
  }

  function parseCase(): ParseResult<CaseClause> {
    const token = peek();
    if (!(token.kind === "ident" && token.text === "case")) {
      return fail(
        `Expected 'case' but found ${describe(token)} at offset ${token.offset}`
      );
    }
    next(); // "case"
    const pattern = parsePattern();
    if (!pattern.isOk) return pattern;
    const arrow = expectPunct("=>");
    if (!arrow.isOk) return arrow;
    const body = parseExpression();
    if (!body.isOk) return body;
    const end = expectPunct(";");
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: { kind: "case", pattern: pattern.value, body: body.value },
    };
  }

  function parsePattern(): ParseResult<MatchPattern> {
    const token = peek();
    if (token.kind === "ident" && token.text === "_") {
      next();
      return { isOk: true, value: { kind: "wildcard" } };
    }
    if (token.kind === "number") {
      return parseNumber();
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
    if (token.kind === "string") {
      next();
      return { isOk: true, value: { kind: "string", text: token.text } };
    }
    if (
      token.kind === "ident" &&
      (token.text === "true" || token.text === "false")
    ) {
      next();
      return { isOk: true, value: { kind: "boolean", text: token.text } };
    }
    if (token.kind === "ident") {
      // The remaining identifiers stand a struct case: the struct name
      // — a qualified path and an optional type-argument list exactly
      // as an is-check's target carries them — and the optional field
      // bindings the case stands. A type name is no struct: a case's
      // brand decides by a declared struct, and Int or Str names none.
      const atom = parseTypeAtom();
      if (!atom.isOk) return atom;
      const target = atom.value;
      if (typeof target === "string" || target.kind !== "structType") {
        const named =
          typeof target === "string" ? `'${target}'` : describe(token);
        return fail(
          `The Tuff program's match case pattern names ${named}, which is no struct — a case's struct pattern decides by a declared struct's brand, so a type name stands no case; give the case a literal pattern, a _ case, or a struct the program declares`
        );
      }
      let fields: StructPatternField[] = [];
      if (atPunct("{")) {
        const parsedPattern = parseStructPattern("match case");
        if (!parsedPattern.isOk) return parsedPattern;
        fields = parsedPattern.value.fields;
      }
      return {
        isOk: true,
        value: { kind: "structCase", type: target, fields: fields },
      };
    }
    return fail(
      `Expected a literal pattern, '_', or a struct name but found ${describe(token)} at offset ${token.offset}`
    );
  }

  // A type — the right side of is, a let annotation, a parameter or
  // return annotation: a function type or a plain type. Function types
  // are writable wherever a type is written; inside a function type the
  // parameters and the return are plain types, so function types do not
  // nest.
  function parseType(): ParseResult<BaseType | FnType> {
    const token = peek();
    if (token.kind === "punct" && token.text === "(") {
      return parseFnType();
    }
    const first = parseTypeAtom();
    if (!first.isOk) return first;
    // A union: `|`-separated type forms, each a type atom — a base type
    // with its optional type-argument list. A value satisfies the union
    // by satisfying any member. `||` is the logical-or token, a distinct
    // punct the lexer matches first, so a union's `|` never collides.
    if (!atPunct("|")) return first;
    const members: BaseType[] = [first.value];
    while (atPunct("|")) {
      next(); // "|"
      const member = parseTypeAtom();
      if (!member.isOk) return member;
      members.push(member.value);
    }
    return { isOk: true, value: { kind: "unionType", members } };
  }

  // A type atom: a base type with its optional type-argument list. A
  // struct name in type position carries the list — `Option<I32>` in an
  // annotation, `Some<I32>` as an is-check target. The scan is
  // speculative and carries no follow token: type position holds no
  // comparison for '<' to be, so the list's own shape is the proof, and
  // a failed scan restores the position for the caller's grammar — the
  // comparison tier after an is target, the statement end after an
  // annotation.
  function parseTypeAtom(): ParseResult<BaseType> {
    const base = parseBaseType();
    if (!base.isOk) return base;
    if (
      typeof base.value !== "string" &&
      base.value.kind === "structType" &&
      atPunct("<")
    ) {
      const save = pos;
      const scanned = scanTypeArgs();
      if (scanned.isOk) {
        return {
          isOk: true,
          value: {
            kind: "structType",
            name: base.value.name,
            typeArgs: scanned.value,
          },
        };
      }
      pos = save;
    }
    return base;
  }

  // A struct pattern: the field list an is-pattern or a match case
  // binds — `Name { field : name, ... }`. The braces hold one entry per
  // bound field — a field name, ':', and the name the entry binds —
  // separated by commas, with the same optional trailing semicolon
  // struct literals have. Binding names only: a literal value or a
  // nested pattern is no entry, and the name a binding stands is the
  // grammar's proof. The position names the defect's family: an
  // is-pattern binds in a then branch, a match case in its body.
  function parseStructPattern(where: string): ParseResult<StructPattern> {
    next(); // "{"
    const fields: StructPatternField[] = [];
    if (!atPunct("}")) {
      for (;;) {
        const fieldName = expectIdent();
        if (!fieldName.isOk) return fieldName;
        const colon = expectPunct(":");
        if (!colon.isOk) return colon;
        const binding = expectIdent();
        if (!binding.isOk) return binding;
        // A brace after the bound name would open a nested pattern:
        // the entry binds one name, so the grammar rejects the shape
        // here rather than letting the closing-brace check report a
        // brace the entry never closed.
        if (atPunct("{")) {
          return fail(
            `The Tuff program's ${where} binds names, not patterns: the entry for '${fieldName.value.text}' is followed by a '{' that would open a nested pattern — an entry is a declared field's name, a colon, and the one name the entry binds, so the grammar reads the name and stops; bind the field to a name — 'P { x : foo }' — and decide the nested struct with a check of its own`
          );
        }
        fields.push({
          name: fieldName.value.text,
          binding: binding.value.text,
        });
        // A semicolon before the closing brace is optional — the same
        // freedom struct literals have — trailing alone: the entry
        // separator stays the comma, and a semicolon the brace does not
        // follow is put back for the closing-brace check to report.
        if (atPunct(";")) {
          const save = pos;
          next();
          if (!atPunct("}")) pos = save;
        }
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct("}");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: { kind: "structPattern", fields: fields },
    };
  }

  // A function type: (T, T, ...) => T with zero or more parameters. The
  // parameters and the return type are plain types.
  function parseFnType(): ParseResult<FnType> {
    next(); // "("
    const params: BaseType[] = [];
    if (!atPunct(")")) {
      for (;;) {
        const param = parseBaseType();
        if (!param.isOk) return param;
        params.push(param.value);
        if (!atPunct(",")) break;
        next();
      }
    }
    const close = expectPunct(")");
    if (!close.isOk) return close;
    const arrow = expectPunct("=>");
    if (!arrow.isOk) return arrow;
    const returnType = parseBaseType();
    if (!returnType.isOk) return returnType;
    return {
      isOk: true,
      value: {
        kind: "fnType",
        params: params,
        returnType: returnType.value,
      },
    };
  }

  function parseBaseType(): ParseResult<BaseType> {
    const token = peek();
    if (token.kind === "punct" && token.text === "[") {
      // The unsized form is a pointee's alone: a bare annotation site
      // requires the length.
      return parseArrayType(false);
    }
    if (token.kind === "punct" && token.text === "*") {
      return parseRefType();
    }
    // A literal token in type position is the literal type itself: the
    // type whose only value is that exact literal. The dispatch precedes
    // the type-name lookup, so a quoted "Str" is the string's literal
    // type, never the Str name.
    if (
      token.kind === "string" ||
      token.kind === "char" ||
      token.kind === "number"
    ) {
      return parseLiteralType();
    }
    const typeName = TYPE_NAMES.find((name) => name === token.text);
    if (typeName !== undefined) {
      next();
      // The postfix length notation belongs to Str alone: Str[3] is
      // the array type [Str; 3], the string counterpart of [I32; 3].
      if (typeName === "Str" && atPunct("[")) {
        return parseStrPostfix();
      }
      return { isOk: true, value: typeName };
    }
    // An identifier that is not a type name is a struct name: the checker
    // resolves it against the program's struct declarations. A qualified
    // name — ident :: ident — names a struct inside a namespace, and the
    // path's segments join through the namespace module into the one name
    // the tables key.
    if (token.kind === "ident") {
      // true and false are identifier tokens that expression position
      // reads as boolean literals, and the type position reads them the
      // same way: they are the boolean literal types, so a struct named
      // after one stands by its qualified name alone.
      if (token.text === "true" || token.text === "false") {
        next();
        return {
          isOk: true,
          value: {
            kind: "literalType",
            value: token.text === "true",
            tag: undefined,
            source: token.text,
          },
        };
      }
      next();
      const segments = [token.text];
      while (atPunct("::")) {
        next(); // "::"
        const segment = expectIdent();
        if (!segment.isOk) return segment;
        segments.push(segment.value.text);
      }
      return {
        isOk: true,
        value: { kind: "structType", name: joinPath(segments) },
      };
    }
    return fail(
      `Expected a type name but found ${describe(token)} at offset ${token.offset}`
    );
  }

  // The literal type: the literal token in type position stands as the
  // type whose only value is that exact literal. The string token's text
  // is the characters unescaped — the lexer decoded them — and the
  // source spelling re-escapes them; the number token goes through
  // parseNumber, so its suffix validates and strips as it does in
  // expression position, and the source keeps the written spelling; the
  // character token takes expression position's single-character rule,
  // and its value is the character's code point, the value a character
  // literal evaluates to.
  function parseLiteralType(): ParseResult<LiteralType> {
    const token = peek();
    if (token.kind === "string") {
      next();
      return {
        isOk: true,
        value: {
          kind: "literalType",
          value: token.text,
          tag: undefined,
          source: JSON.stringify(token.text),
        },
      };
    }
    if (token.kind === "char") {
      next();
      if (token.text.length !== 1) {
        return fail(
          `Expected a single character inside the character literal at offset ${token.offset}, but found '${token.text}'`
        );
      }
      return {
        isOk: true,
        value: {
          kind: "literalType",
          value: token.text.codePointAt(0) as number,
          tag: undefined,
          source: `'${token.text}'`,
        },
      };
    }
    const source = token.text;
    const parsed = parseNumber();
    if (!parsed.isOk) return parsed;
    return {
      isOk: true,
      value: {
        kind: "literalType",
        value: Number(parsed.value.text),
        tag: parsed.value.tag,
        source,
      },
    };
  }

  // An array type: [Element; Length], or — only where a reference
  // pointee is parsed — [Element] with no length at all. The element is
  // a type name; everywhere else the length is required, and a missing
  // ';' is the defect expectPunct reports.
  function parseArrayType(allowUnsized: boolean): ParseResult<ArrayType> {
    next(); // "["
    const elementToken = peek();
    const element = TYPE_NAMES.find((name) => name === elementToken.text);
    if (element === undefined) {
      return fail(
        `Expected a type name but found ${describe(elementToken)} at offset ${elementToken.offset}`
      );
    }
    next();
    // The unsized form belongs to reference pointees alone.
    if (allowUnsized && atPunct("]")) {
      next();
      return {
        isOk: true,
        value: {
          kind: "arrayType",
          element: element,
          length: undefined,
        },
      };
    }
    const semi = expectPunct(";");
    if (!semi.isOk) return semi;
    const length = parseArrayLength();
    if (!length.isOk) return length;
    const close = expectPunct("]");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: {
        kind: "arrayType",
        element: element,
        length: length.value,
      },
    };
  }

  // The array length token: a plain number. A suffixed or fractional
  // token is not a length (Number("2U8") would silently be NaN).
  function parseArrayLength(): ParseResult<number> {
    const lengthToken = peek();
    if (lengthToken.kind !== "number" || !/^\d+$/.test(lengthToken.text)) {
      return fail(
        `Expected an array length but found ${describe(lengthToken)} at offset ${lengthToken.offset}`
      );
    }
    next();
    return { isOk: true, value: Number(lengthToken.text) };
  }

  // The Str postfix notation: after the Str name is consumed, a
  // following [Length] turns it into the length-pinned string type —
  // Str[Length] is the type of a string of exactly Length characters,
  // the string counterpart of the bracket array [Str; Length]. The
  // notation belongs to Str alone; every other type name keeps the
  // single prefix spelling.
  function parseStrPostfix(): ParseResult<PinnedStringType> {
    const open = expectPunct("[");
    if (!open.isOk) return open;
    const length = parseArrayLength();
    if (!length.isOk) return length;
    const close = expectPunct("]");
    if (!close.isOk) return close;
    return {
      isOk: true,
      value: {
        kind: "pinnedStringType",
        length: length.value,
      },
    };
  }

  // A reference type: *mut Name, *global Name, or *Name. The pointee is a
  // type name, an array type — sized or, alone among type sites, unsized —
  // a length-pinned string, or another reference type, so **I32,
  // *mut *I32, *[I32; 3], *[I32], and *global Str[4] parse at any depth.
  function parseRefType(): ParseResult<
    MutRefType | SharedRefType | GlobalRefType
  > {
    next(); // "*"
    // The keywords after the * are optional: *mut Name is a mutable
    // reference type, *global Name a program-lifetime (global) reference,
    // and *Name a shared one.
    let kind: "mut" | "global" | "shared" = "shared";
    const modToken = peek();
    if (modToken.kind === "ident") {
      if (modToken.text === "mut") {
        next();
        kind = "mut";
      } else if (modToken.text === "global") {
        next();
        kind = "global";
      }
    }
    const pointeeToken = peek();
    let pointee: RefPointee;
    if (pointeeToken.kind === "punct" && pointeeToken.text === "*") {
      const nested = parseRefType();
      if (!nested.isOk) return nested;
      pointee = nested.value;
    } else if (pointeeToken.kind === "punct" && pointeeToken.text === "[") {
      // A pointee may omit the length: *[I32] points at an array the
      // type does not size.
      const array = parseArrayType(true);
      if (!array.isOk) return array;
      pointee = array.value;
    } else {
      const name = TYPE_NAMES.find(
        (candidate) => candidate === pointeeToken.text
      );
      if (name === undefined) {
        return fail(
          `Expected a type name but found ${describe(pointeeToken)} at offset ${pointeeToken.offset}`
        );
      }
      next();
      // The pointee may carry the Str postfix notation: *Str[3] points
      // at the length-3 string type Str[3].
      if (name === "Str" && atPunct("[")) {
        const postfix = parseStrPostfix();
        if (!postfix.isOk) return postfix;
        pointee = postfix.value;
      } else {
        pointee = name;
      }
    }
    if (kind === "global") {
      return {
        isOk: true,
        value: { kind: "globalRefType", pointee: pointee },
      };
    }
    return {
      isOk: true,
      value:
        kind === "mut"
          ? { kind: "mutRefType", pointee: pointee }
          : { kind: "sharedRefType", pointee: pointee },
    };
  }

  function parseProgram(): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (peek().kind !== "eof") {
      const statement = parseStatement(false, true);
      if (!statement.isOk) return statement;
      statements.push(statement.value);
    }
    return { isOk: true, value: statements };
  }

  // The module body's statement list: a fn-body list with `out` open —
  // an out let or out fn marks the module's record — and `namespace`
  // closed, a module body holding no namespace declarations. The list
  // runs to end of input with no final-expression requirement: the
  // module's value is its record, not an expression.
  function parseModuleBody(): ParseResult<Statement[]> {
    const statements: Statement[] = [];
    while (peek().kind !== "eof") {
      const statement = parseStatement(true, false);
      if (!statement.isOk) return statement;
      statements.push(statement.value);
    }
    return { isOk: true, value: statements };
  }

  return { parseProgram, parseModuleBody };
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

/**
 * Parses a module's source text into its body statements: the fn-body
 * statement list with `out` open, the module's record marked by its out
 * declarations, and no final-expression requirement — the module's value
 * is its record.
 * @param moduleSource - the module text to parse
 * @returns the parsed statements, or a parse error
 */
export function parseModule(moduleSource: string): Result<Statement[], Error> {
  try {
    const lexed = tokenize(moduleSource);
    if (!lexed.isOk) {
      return parseError(lexed.error.message, moduleSource, "module", "parseModule");
    }
    const parsed = createParser(lexed.value).parseModuleBody();
    if (!parsed.isOk) {
      return parseError(parsed.error.message, moduleSource, "module", "parseModule");
    }
    return { isOk: true, value: parsed.value };
  } catch (e) {
    // Nothing in this module throws; a runtime exception (e.g. stack
    // overflow on deeply nested input) is converted here.
    return parseError(String(e), moduleSource, "module", "parseModule");
  }
}

function parseError(
  message: string,
  tuffSource: string,
  noun = "program",
  stage = "parseTuff"
): Result<never, Error> {
  return err({
    kind: "compile",
    message: `The Tuff ${noun} failed to parse: ${message}`,
    context: `${stage} parsing the Tuff ${noun}: ${tuffSource}`,
    purpose: `A Tuff ${noun} must be written in valid Tuff syntax`,
    fix: `Fix the Tuff ${noun}'s syntax at the reported location`,
  });
}