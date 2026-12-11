import type { Error, Result } from "../../types.ts";
import { err } from "../../types.ts";
import type {
  BaseType,
  Expression,
  FnType,
  Parameter,
  Statement,
  StructField,
} from "../ast.ts";
import type { ParseResult, Token } from "../lexer.ts";
import { fail, tokenize } from "../lexer.ts";
import { joinPath } from "../namespace.ts";
import { createExpressionParser } from "./parser-expressions.ts";
import { createParserState } from "./parser-state.ts";
import { createTypeParser } from "./parser-types.ts";

// The parser: the state carries the token list's position and the token
// plumbing, the type and expression families stand in their own modules
// and are reached through their factories' returned objects, and the
// statement productions stay the parser's own; the returned object
// exposes only the program entry point.
function createParser(tokens: Token[]) {
  // The parser state: the position in the token list and the token
  // plumbing the productions read and advance through. The productions
  // hold no other state of their own.
  const state = createParserState(tokens);
  const {
    peek,
    next,
    atPunct,
    describe,
    expectPunct,
    expectIdent,
    expectStatementEnd,
  } = state;
  // The type family: its own module's factory over the state — the
  // expression family's productions reach the type productions through
  // this object, and the type family never reaches back, keeping the
  // file-level graph a DAG.
  const types = createTypeParser(state);
  // The expression family: its own module's factory over the state, the
  // type productions, and the block-statement parser injected — a block
  // expression's `{ ... }` reaches the statement productions through it,
  // breaking the expression ↔ statement cycle without an import. The
  // statement productions reach the expression dispatcher through the
  // returned object.
  const expressions = createExpressionParser(
    state,
    types,
    parseBlockStatements
  );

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
      const following = tokens[state.pos + 1];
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
      const nameToken = tokens[state.pos + 1];
      const brace = tokens[state.pos + 2];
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
      const nameToken = tokens[state.pos + 1];
      const brace = tokens[state.pos + 2];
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
        const following = tokens[state.pos + 1];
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
        const fieldType = types.parseType();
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
    const target = types.parseType();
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
        const paramType = types.parseType();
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
        const parsed = types.parseType();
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
      body = expressions.parseExpression();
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
      const parsed = types.parseType();
      if (!parsed.isOk) return parsed;
      annotation = parsed.value;
    }
    let init: Expression | undefined;
    if (atPunct("=")) {
      next();
      const parsedInit = expressions.parseExpression();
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
    const condition = expressions.parseExpression();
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
    const expression = expressions.parseExpression();
    if (!expression.isOk) return expression;
    const end = expectStatementEnd();
    if (!end.isOk) return end;
    return {
      isOk: true,
      value: { kind: "expr", expression: expression.value },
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