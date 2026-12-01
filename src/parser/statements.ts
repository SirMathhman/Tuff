import type {
  Block,
  Expression,
  FunctionDef,
  FunctionParam,
  IfExpression,
  LetStatement,
  MatchCase,
  MatchPattern,
  NamespaceDef,
  ObjectDef,
  Statement,
  StructDef,
  StructField,
  WhileStatement,
} from "../ast.ts";
import { isTypeName, joinPath, type TypeAnnotation } from "../ast.ts";
import type { TuffError } from "../errors.ts";
import type { Token } from "../lexer.ts";
import type { ErrResult, Result } from "../result.ts";
import {
  isFieldAssignStart,
  parseFieldAssignStatement,
} from "./field-assign.ts";
import {
  isIndexAssignStart,
  parseIndexAssignStatement,
} from "./index-assign.ts";
import {
  advance,
  compoundOp,
  describeToken,
  peek,
  peekAt,
  tokenValue,
  type Cursor,
  type ExprRule,
} from "./factor.ts";

/**
 * Builds a parse diagnostic.
 *
 * @param message - The human-readable problem.
 * @param position - The source position to report.
 * @param hint - A short suggestion for how to fix the problem.
 * @purpose Gives every parse rule one identical error shape without repeating the object literal.
 */
function parseError(message: string, position: number, hint: string): ErrResult<TuffError> {
  return { ok: false, error: { kind: "parse", message, position, hint } };
}

/**
 * Reports whether a token starts an assignment-shaped tail after a field name.
 *
 * @param token - The token immediately after the field name.
 * @returns True when the chain continues into a write (`x = v`, `x += v`, `x.y`, or `x[0]`).
 * @purpose Gives the 'this.' and 'global.this.' dispatches one shared test for what follows the field name.
 */
function isWriteTail(token: Token): boolean {
  return (
    token.type === "EQ" ||
    compoundOp(token) !== null ||
    token.type === "DOT" ||
    token.type === "LBRACKET"
  );
}

/**
 * Builds the diagnostic for using the reserved keyword 'this' as an identifier.
 *
 * @param token - The offending 'this' token, for its source position.
 * @param hint - A site-specific hint naming the kind of name expected here.
 * @purpose Gives every declaration site (let, struct field, fn name, parameter) one identical error shape.
 */
function reservedThisError(token: Token, hint: string): ErrResult<TuffError> {
  return parseError("'this' is a reserved keyword", token.position, hint);
}

/**
 * Parses one statement in statement position, or reports that the current
 * token does not start a statement.
 *
 * This is the single statement rule shared by the program loop and the
 * while-body parser, so the two can never drift apart. The expression rule
 * (`parseOr`) and the block rule (`parseBlock`) are passed in as parameters
 * rather than imported, so this file never depends on the files that depend
 * on it.
 *
 * @param cursor - The shared token cursor.
 * @param parseOr - The top-level expression rule, used for initializers, conditions, bodies, and assignment right-hand sides.
 * @param parseBlock - The block rule, used when a statement begins with `{`.
 * @returns The parsed statement, `null` when the current token starts no
 *   statement (the caller decides what that means), or a parse diagnostic.
 * @purpose Shared statement-position dispatch for programs and while bodies.
 */
export function parseStatement(
  cursor: Cursor,
  parseOr: ExprRule,
  parseBlock: (cursor: Cursor) => Result<Block, TuffError>,
): Result<Statement | null, TuffError> {
  const head = peek(cursor);
  if (head.type === "LET") {
    return parseLetStatement(cursor, parseOr);
  }
  if (
    head.type === "IDENT" &&
    (peekAt(cursor, 1).type === "EQ" || compoundOp(peekAt(cursor, 1)) !== null)
  ) {
    return parseAssignStatement(cursor, parseOr);
  }
  if (
    head.type === "IDENT" &&
    tokenValue(head) === "this" &&
    peekAt(cursor, 1).type === "DOT" &&
    peekAt(cursor, 2).type === "IDENT" &&
    isWriteTail(peekAt(cursor, 3))
  ) {
    // 'this' names the current scope, so a 'this.' write resolves through the
    // named variable exactly as its read does: skip the 'this .' prefix and
    // re-dispatch, so 'this.x = v', 'this.p.x = v', and 'this.a[0] = v'
    // become plain, field, and element writes on the named variable. A bare
    // 'this.x' read (no assignment-shaped chain) still falls through to the
    // trailing-expression parse.
    advance(cursor);
    advance(cursor);
    return parseStatement(cursor, parseOr, parseBlock);
  }
  if (
    head.type === "GLOBAL" &&
    peekAt(cursor, 1).type === "DOT" &&
    peekAt(cursor, 2).type === "IDENT" &&
    tokenValue(peekAt(cursor, 2)) === "this" &&
    peekAt(cursor, 3).type === "DOT" &&
    peekAt(cursor, 4).type === "IDENT" &&
    isWriteTail(peekAt(cursor, 5))
  ) {
    // 'global.this' pins the same mechanism to the top-level scope: skip the
    // 'global . this .' prefix and re-dispatch, then mark the resulting
    // assignment target as global so it resolves against the root
    // environment.
    advance(cursor);
    advance(cursor);
    advance(cursor);
    advance(cursor);
    const statement = parseStatement(cursor, parseOr, parseBlock);
    if (!statement.ok || statement.value === null) {
      return statement;
    }
    markGlobalTarget(statement.value);
    return statement;
  }
  if (
    head.type === "IDENT" &&
    peekAt(cursor, 1).type === "DOT" &&
    isFieldAssignStart(cursor)
  ) {
    return parseFieldAssignStatement(cursor, parseOr);
  }
  if (head.type === "IDENT" && isIndexAssignStart(cursor)) {
    return parseIndexAssignStatement(cursor, parseOr);
  }
  if (head.type === "LBRACE" && isStatementBlock(cursor)) {
    return parseBlock(cursor);
  }
  if (head.type === "IF") {
    const statement = parseIfExpression(cursor, true, parseOr);
    if (!statement.ok) {
      return statement;
    }
    // In statement position an if is an if-statement: its branches are
    // statements, not value-producing expressions.
    return { ok: true, value: statement.value as IfExpression };
  }
  if (head.type === "WHILE") {
    return parseWhileStatement(cursor, parseOr, parseBlock);
  }
  if (head.type === "FN") {
    return parseFnStatement(cursor, parseOr);
  }
  if (head.type === "STRUCT") {
    return parseStructStatement(cursor);
  }
  if (head.type === "NAMESPACE") {
    return parseNamespaceStatement(cursor, parseOr);
  }
  if (head.type === "OBJECT") {
    return parseObjectStatement(cursor, parseOr, parseBlock);
  }
  return { ok: true, value: null };
}

/**
 * Parses a type annotation: `':' ('[Element; Length]' | TypeName)`, where a
 * type name may also be a user-defined struct name.
 *
 * @param cursor - The shared token cursor positioned on the `:`.
 * @returns The parsed annotation, or a parse diagnostic.
 * @purpose Shared by let statements and struct fields so the annotation grammar cannot drift between the two.
 */
function parseTypeAnnotation(
  cursor: Cursor,
): Result<TypeAnnotation, TuffError> {
  advance(cursor);
  const head = peek(cursor);
  if (head.type === "LBRACKET") {
    advance(cursor);
    const elementToken = peek(cursor);
    const elementName =
      elementToken.type === "IDENT" ? tokenValue(elementToken) : "";
    if (!isTypeName(elementName)) {
      return parseError("expected a type name after ':'", elementToken.position, "name the expected type: 'Int' or 'Bool'");
    }
    advance(cursor);
    const semi = peek(cursor);
    if (semi.type !== "SEMICOLON") {
      return parseError(`expected ';' after the element type, found ${describeToken(semi)}`, semi.position, "separate the element type and length with ';'");
    }
    advance(cursor);
    const lengthToken = peek(cursor);
    if (lengthToken.type !== "INT") {
      return parseError(`expected an integer length, found ${describeToken(lengthToken)}`, lengthToken.position, "give the array's declared length as a non-negative integer");
    }
    const length = Number(tokenValue(lengthToken));
    if (length === 0) {
      return parseError("array length must be at least 1", lengthToken.position, "declare a length of one or more elements");
    }
    advance(cursor);
    const close = peek(cursor);
    if (close.type !== "RBRACKET") {
      return parseError(`expected ']' after the array length, found ${describeToken(close)}`, close.position, "close the array annotation with ']'");
    }
    advance(cursor);
    return { ok: true, value: { element: elementName, length } };
  }
  const nameToken = head;
  if (nameToken.type !== "IDENT") {
    return parseError("expected a type name after ':'", nameToken.position, "name the expected type: 'Int' or 'Bool'");
  }
  const segments = [tokenValue(nameToken)];
  advance(cursor);
  // A qualified name ('Foo::Point') names a struct inside a namespace; the
  // segments are joined into one key so validation looks it up in the struct
  // table exactly as the namespace registered it.
  while (peek(cursor).type === "SCOPE") {
    advance(cursor);
    const segment = peek(cursor);
    if (segment.type !== "IDENT") {
      return parseError("expected an identifier after '::'", segment.position, "name the next segment of the qualified type name");
    }
    advance(cursor);
    segments.push(tokenValue(segment));
  }
  const name = joinPath(segments);
  // A primitive name stays a plain type name; any other name is treated as a
  // struct name, which validation resolves against the struct table.
  return {
    ok: true,
    value: isTypeName(name)
      ? name
      : { kind: "struct", name, position: nameToken.position },
  };
}

/**
 * Parses a struct definition statement:
 * `'struct' IDENT '{' field (',' field)* '}'`, where each field is
 * `['mut'] IDENT ':' TypeName`.
 *
 * @param cursor - The shared token cursor positioned on the `struct` keyword.
 * @returns The parsed struct definition, or a parse diagnostic.
 * @purpose Declares a named struct with typed fields; every field requires a type annotation, and a `mut` field may later be written through a field-assignment statement.
 */
function parseStructStatement(cursor: Cursor): Result<StructDef, TuffError> {
  const structToken = peek(cursor);
  advance(cursor);
  const name = peek(cursor);
  if (name.type !== "IDENT") {
    return parseError("expected a struct name after 'struct'", name.position, "give the struct a name made of letters, digits, and underscores");
  }
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LBRACE") {
    return parseError("expected '{' after the struct name", open.position, "wrap the field list in braces: 'struct Point { x : Int, y : Int }'");
  }
  advance(cursor);
  const fields: StructField[] = [];
  if (peek(cursor).type !== "RBRACE") {
    for (;;) {
      let mutable = false;
      if (peek(cursor).type === "MUT") {
        mutable = true;
        advance(cursor);
      }
      const fieldName = peek(cursor);
      if (fieldName.type !== "IDENT") {
        return parseError("expected a field name", fieldName.position, "name each field before its type annotation");
      }
      if (tokenValue(fieldName) === "this") {
        return reservedThisError(
          fieldName,
          "choose another field name; 'this' names the current scope",
        );
      }
      advance(cursor);
      const colon = peek(cursor);
      if (colon.type !== "COLON") {
        return parseError("expected ':' after the field name", colon.position, "annotate the field's type: 'x : Int'");
      }
      const annotation = parseTypeAnnotation(cursor);
      if (!annotation.ok) {
        return annotation;
      }
      fields.push({
        name: tokenValue(fieldName),
        type: annotation.value,
        mutable,
        position: fieldName.position,
      });
      const sep = peek(cursor);
      if (sep.type === "COMMA") {
        advance(cursor);
        continue;
      }
      break;
    }
  }
  const close = peek(cursor);
  if (close.type !== "RBRACE") {
    return parseError("expected '}' after the last field", close.position, "close the struct definition with '}'");
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "struct",
      name: tokenValue(name),
      fields,
      position: structToken.position,
    },
  };
}

/**
 * Parses a namespace definition statement:
 * `'namespace' IDENT '{' member* '}'`, where each member is a function
 * definition, a struct definition, a nested namespace, or a constant `let`
 * whose initializer is an integer or boolean literal.
 *
 * @param cursor - The shared token cursor positioned on the `namespace` keyword.
 * @param parseOr - The top-level expression rule, used for member bodies and initializers.
 * @returns The parsed namespace definition, or a parse diagnostic.
 * @purpose Groups declarations under a qualified name; members are reachable from outside as `Name.member`.
 */
function parseNamespaceStatement(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<NamespaceDef, TuffError> {
  const nsToken = peek(cursor);
  advance(cursor);
  const name = peek(cursor);
  if (name.type !== "IDENT") {
    return parseError("expected a namespace name after 'namespace'", name.position, "give the namespace a name made of letters, digits, and underscores");
  }
  if (tokenValue(name) === "this") {
    return reservedThisError(name, "choose another name; 'this' names the current scope");
  }
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LBRACE") {
    return parseError("expected '{' after the namespace name", open.position, "wrap the member list in braces: 'namespace Foo { ... }'");
  }
  advance(cursor);
  const statements: Statement[] = [];
  while (peek(cursor).type !== "RBRACE") {
    const head = peek(cursor);
    if (head.type === "FN") {
      const statement = parseFnStatement(cursor, parseOr);
      if (!statement.ok) {
        return statement;
      }
      statements.push(statement.value);
      continue;
    }
    if (head.type === "STRUCT") {
      const statement = parseStructStatement(cursor);
      if (!statement.ok) {
        return statement;
      }
      statements.push(statement.value);
      continue;
    }
    if (head.type === "NAMESPACE") {
      const statement = parseNamespaceStatement(cursor, parseOr);
      if (!statement.ok) {
        return statement;
      }
      statements.push(statement.value);
      continue;
    }
    if (head.type === "LET") {
      const statement = parseLetStatement(cursor, parseOr);
      if (!statement.ok) {
        return statement;
      }
      const letStatement = statement.value;
      if (letStatement.mutable) {
        return parseError("'mut' is not allowed in a namespace", letStatement.position, "namespace constants are immutable: drop 'mut'");
      }
      if (
        letStatement.initializer.kind !== "int" &&
        letStatement.initializer.kind !== "bool"
      ) {
        return parseError("namespace constants must be literal values", letStatement.initializer.position, "initialize with an integer or boolean literal, e.g. 'let x = 10;'");
      }
      statements.push(letStatement);
      continue;
    }
    return parseError("only 'fn', 'struct', 'namespace', and constant 'let' are allowed in a namespace", head.position, "move this statement out of the namespace body");
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "namespace",
      name: tokenValue(name),
      statements,
      position: nsToken.position,
    },
  };
}

/**
 * Parses an object definition statement:
 * `'object' IDENT '{' statement* '}'`, where the body is a block of ordinary
 * statements — `let` members become the object's fields, `fn` members become
 * its methods, and any other statement runs once at declaration.
 *
 * @param cursor - The shared token cursor positioned on the `object` keyword.
 * @param parseOr - The top-level expression rule, used for initializers and bodies.
 * @param parseBlock - The block rule, forwarded to the body's statement dispatch.
 * @returns The parsed object definition, or a parse diagnostic.
 * @purpose Declares a singleton with shared mutable state; members are reachable from outside as `Name::member`.
 */
function parseObjectStatement(
  cursor: Cursor,
  parseOr: ExprRule,
  parseBlock: (cursor: Cursor) => Result<Block, TuffError>,
): Result<ObjectDef, TuffError> {
  const objectToken = peek(cursor);
  advance(cursor);
  const name = peek(cursor);
  if (name.type !== "IDENT") {
    return parseError("expected an object name after 'object'", name.position, "give the object a name made of letters, digits, and underscores");
  }
  if (tokenValue(name) === "this") {
    return reservedThisError(name, "choose another name; 'this' names the current scope");
  }
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LBRACE") {
    return parseError("expected '{' after the object name", open.position, "wrap the member list in braces: 'object Name { ... }'");
  }
  advance(cursor);
  // The body parses exactly like a program body: statements until one does
  // not start, then a single trailing expression, then '}'.
  const statements: Statement[] = [];
  for (;;) {
    const statement = parseStatement(cursor, parseOr, parseBlock);
    if (!statement.ok) {
      return statement;
    }
    if (statement.value === null) {
      break;
    }
    statements.push(statement.value);
  }
  let tail: Expression | null = null;
  if (peek(cursor).type !== "RBRACE") {
    const expression = parseOr(cursor, null);
    if (!expression.ok) {
      return expression;
    }
    tail = expression.value;
  }
  const close = peek(cursor);
  if (close.type !== "RBRACE") {
    return parseError("expected '}' after the last member", close.position, "close the object definition with '}'");
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "object",
      name: tokenValue(name),
      statements,
      tail,
      position: objectToken.position,
    },
  };
}

/**
 * Parses a function definition statement:
 * `'fn' IDENT '(' [param (',' param)*] ')' ':' TypeName '=>' expr ';'`,
 * where each param is `IDENT ':' TypeName`.
 *
 * @param cursor - The shared token cursor positioned on the `fn` keyword.
 * @param parseOr - The top-level expression rule, used for the body.
 * @returns The parsed function definition, or a parse diagnostic.
 * @purpose Binds a name to a function with typed parameters and an expression body; annotations are required on every parameter and on the return type.
 */
function parseFnStatement(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<FunctionDef, TuffError> {
  const fnToken = peek(cursor);
  advance(cursor);
  const name = peek(cursor);
  if (name.type !== "IDENT") {
    return parseError("expected a function name after 'fn'", name.position, "give the function a name made of letters, digits, and underscores");
  }
  if (tokenValue(name) === "this") {
    return reservedThisError(name, "choose another name; 'this' names the current scope");
  }
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return parseError("expected '(' after the function name", open.position, "wrap the parameter list in parentheses: 'fn name(a : Int) : Int => ...'");
  }
  advance(cursor);
  const params: FunctionParam[] = [];
  if (peek(cursor).type !== "RPAREN") {
    for (;;) {
      const paramName = peek(cursor);
      if (paramName.type !== "IDENT") {
        return parseError("expected a parameter name", paramName.position, "name each parameter before its type annotation");
      }
      if (tokenValue(paramName) === "this") {
        return reservedThisError(
          paramName,
          "choose another parameter name; 'this' names the current scope",
        );
      }
      advance(cursor);
      const colon = peek(cursor);
      if (colon.type !== "COLON") {
        return parseError("expected ':' after the parameter name", colon.position, "annotate the parameter's type: 'name : Int'");
      }
      advance(cursor);
      const typeToken = peek(cursor);
      const typeName = typeToken.type === "IDENT" ? tokenValue(typeToken) : "";
      if (!isTypeName(typeName)) {
        return parseError("expected a type name after ':'", typeToken.position, "name the expected type: 'Int' or 'Bool'");
      }
      advance(cursor);
      params.push({
        name: tokenValue(paramName),
        type: typeName,
        position: paramName.position,
      });
      const sep = peek(cursor);
      if (sep.type === "COMMA") {
        advance(cursor);
        continue;
      }
      break;
    }
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return parseError("expected ')' after the parameter list", close.position, "close the parameter list with ')'");
  }
  advance(cursor);
  let returnType: FunctionDef["returnType"] = null;
  const returnColon = peek(cursor);
  if (returnColon.type === "COLON") {
    advance(cursor);
    const returnTypeToken = peek(cursor);
    const returnTypeText =
      returnTypeToken.type === "IDENT" ? tokenValue(returnTypeToken) : "";
    if (isTypeName(returnTypeText)) {
      returnType = returnTypeText;
    } else if (returnTypeToken.type === "IDENT") {
      // Any other identifier names a function whose scope snapshot this
      // function returns; validation rejects unknown names.
      returnType = {
        kind: "self",
        name: returnTypeText,
        position: returnTypeToken.position,
      };
    } else {
      return parseError("expected a type name after ':'", returnTypeToken.position, "name the expected type: 'Int' or 'Bool'");
    }
    advance(cursor);
  } else if (returnColon.type !== "ARROW") {
    return parseError("expected ':' after the parameter list", returnColon.position, "annotate the return type ': Int', or omit it and go straight to '=>'");
  }
  const arrow = peek(cursor);
  if (arrow.type !== "ARROW") {
    return parseError("expected '=>' after the return type", arrow.position, "separate the signature from the body with '=>'");
  }
  advance(cursor);
  const body = parseOr(cursor, null);
  if (!body.ok) {
    return body;
  }
  // A block body delimits itself with '}', and a scope body ('this',
  // 'Name::this') is a single keyword-like token, so both take their
  // terminating ';' as optional; any other expression body still needs one
  // to end the definition.
  if (body.value.kind === "block" || body.value.kind === "scope") {
    if (peek(cursor).type === "SEMICOLON") {
      advance(cursor);
    }
  } else {
    const semi = peek(cursor);
    if (semi.type !== "SEMICOLON") {
      return parseError("expected ';' after the function body", semi.position, "end the function definition with ';'");
    }
    advance(cursor);
  }
  return {
    ok: true,
    value: {
      kind: "fn",
      name: tokenValue(name),
      params,
      returnType,
      body: body.value,
      position: fnToken.position,
    },
  };
}

/**
 * Parses a `let` statement: `'let' ['mut'] IDENT '=' expr ';'`.
 *
 * @param cursor - The shared token cursor.
 * @param parseOr - The top-level expression rule, used for the initializer.
 * @returns The parsed statement, or a parse diagnostic.
 * @purpose Binds a name to the value of an initializer expression, optionally mutable.
 */
function parseLetStatement(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<LetStatement, TuffError> {
  const letToken = peek(cursor);
  advance(cursor);
  let mutable = false;
  if (peek(cursor).type === "MUT") {
    mutable = true;
    advance(cursor);
  }
  const name = peek(cursor);
  if (name.type !== "IDENT") {
    return parseError("expected a variable name after 'let'", name.position, "give the variable a name made of letters, digits, and underscores");
  }
  if (tokenValue(name) === "this") {
    return reservedThisError(name, "choose another name; 'this' names the current scope");
  }
  advance(cursor);
  // An optional type annotation: `name : Int`, `name : Bool`, `name : [Element; Length]`, or `name : Point`.
  let annotation: TypeAnnotation | null = null;
  if (peek(cursor).type === "COLON") {
    const parsed = parseTypeAnnotation(cursor);
    if (!parsed.ok) {
      return parsed;
    }
    annotation = parsed.value;
  }
  const eq = peek(cursor);
  if (eq.type !== "EQ") {
    return parseError("expected '=' after the variable name", eq.position, "assign the variable with 'let name = value'");
  }
  advance(cursor);
  const initializer = parseOr(cursor, null);
  if (!initializer.ok) {
    return initializer;
  }
  const semi = peek(cursor);
  if (semi.type !== "SEMICOLON") {
    return parseError("expected ';' after the initializer", semi.position, "end the let statement with ';'");
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "let",
      name: tokenValue(name),
      mutable,
      annotation,
      initializer: initializer.value,
      position: letToken.position,
    },
  };
}

/**
 * Parses an assignment statement: `IDENT ('=' | '+=' | '-=' | '*=' | '/=') expr ';'`.
 *
 * @param cursor - The shared token cursor.
 * @param parseOr - The top-level expression rule, used for the right-hand side.
 * @returns The parsed statement, or a parse diagnostic.
 * @purpose Rebinds an existing mutable variable to a new value; a compound operator desugars to `target = target op value`.
 */
function parseAssignStatement(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<Statement, TuffError> {
  const target = peek(cursor);
  advance(cursor);
  const opToken = peek(cursor);
  const compound = compoundOp(opToken);
  advance(cursor);
  const value = parseOr(cursor, null);
  if (!value.ok) {
    return value;
  }
  const semi = peek(cursor);
  if (semi.type !== "SEMICOLON") {
    return parseError("expected ';' after the assigned value", semi.position, "end the assignment with ';'");
  }
  advance(cursor);
  const ref = {
    kind: "var" as const,
    name: tokenValue(target),
    position: target.position,
  };
  return {
    ok: true,
    value: {
      kind: "assign",
      target: ref,
      value:
        compound === null
          ? value.value
          : {
              kind: "binop",
              op: compound,
              left: ref,
              right: value.value,
              position: opToken.position,
            },
      position: target.position,
    },
  };
}

/**
 * Parses a `while` statement: `'while' '(' expression ')' body`.
 *
 * @param cursor - The shared token cursor positioned on the `while` keyword.
 * @param parseOr - The top-level expression rule, used for the condition and the body.
 * @param parseBlock - The block rule, forwarded to the body's statement dispatch.
 * @returns The parsed while statement, or a parse diagnostic.
 * @purpose Repeats its single-statement body while a parenthesized boolean condition holds.
 */
function parseWhileStatement(
  cursor: Cursor,
  parseOr: ExprRule,
  parseBlock: (cursor: Cursor) => Result<Block, TuffError>,
): Result<WhileStatement, TuffError> {
  const whileToken = peek(cursor);
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return parseError("expected '(' after 'while'", open.position, "wrap the condition in parentheses: 'while (condition) body'");
  }
  advance(cursor);
  const condition = parseOr(cursor, null);
  if (!condition.ok) {
    return condition;
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return parseError("expected ')' after the condition", close.position, "close the condition's parentheses before the body");
  }
  advance(cursor);
  const body = parseWhileBody(cursor, parseOr, parseBlock);
  if (!body.ok) {
    return body;
  }
  return {
    ok: true,
    value: {
      kind: "while",
      condition: condition.value,
      body: body.value,
      position: whileToken.position,
    },
  };
}

/**
 * Parses a while loop's body: a `{ ... }` block, or one self-terminating statement.
 *
 * @param cursor - The shared token cursor positioned on the body's first token.
 * @param parseOr - The top-level expression rule, forwarded to the statement dispatch.
 * @param parseBlock - The block rule, forwarded to the statement dispatch.
 * @returns The parsed body statement, or a parse diagnostic.
 * @purpose Delegates to the shared statement rule so a while body accepts exactly the statements a program body does, but requires one of them.
 */
function parseWhileBody(
  cursor: Cursor,
  parseOr: ExprRule,
  parseBlock: (cursor: Cursor) => Result<Block, TuffError>,
): Result<Statement, TuffError> {
  const statement = parseStatement(cursor, parseOr, parseBlock);
  if (!statement.ok) {
    return statement;
  }
  const body = statement.value;
  if (body !== null) {
    return { ok: true, value: body };
  }
  const head = peek(cursor);
  return parseError("expected a statement after the condition", head.position, "give the loop a body: a '{ ... }' block or a single statement ending in ';'");
}

/**
 * Parses an if-expression: `'if' '(' expression ')' expression ['else' expression]`.
 *
 * @param cursor - The shared token cursor.
 * @param allowMissingElse - Whether a missing else branch is permitted; only if-statements (statement position) may omit it, and an expression then-branch must then be terminated by ';'.
 * @param parseOr - The top-level expression rule, used for the condition and both branches.
 * @returns The parsed if-expression, or a parse diagnostic.
 * @purpose Selects one of two branch expressions based on a parenthesized boolean condition.
 */
export function parseIfExpression(
  cursor: Cursor,
  allowMissingElse: boolean,
  parseOr: ExprRule,
): Result<Expression, TuffError> {
  const ifToken = peek(cursor);
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return parseError("expected '(' after 'if'", open.position, "wrap the condition in parentheses: 'if (condition) then else other'");
  }
  advance(cursor);
  const condition = parseOr(cursor, null);
  if (!condition.ok) {
    return condition;
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return parseError("expected ')' after the condition", close.position, "close the condition's parentheses before the then branch");
  }
  advance(cursor);
  const thenBranch = parseOr(cursor, null);
  if (!thenBranch.ok) {
    return thenBranch;
  }
  const elseToken = peek(cursor);
  let elseBranch: Expression | null = null;
  if (elseToken.type === "ELSE") {
    advance(cursor);
    const branch = parseOr(cursor, null);
    if (!branch.ok) {
      return branch;
    }
    elseBranch = branch.value;
  } else if (!allowMissingElse) {
    // In expression position the else branch is always required.
    return parseError("expected 'else' after the then branch", elseToken.position, "add an 'else' branch: 'if (condition) then else other'");
  } else if (thenBranch.value.kind === "block") {
    // In statement position a block then-branch delimits itself, so a missing
    // else leaves the following tokens to the statement loop or the tail.
  } else if (elseToken.type !== "SEMICOLON") {
    // An expression then-branch must be terminated by ';' so the if-statement
    // ends where the statement does.
    return parseError("expected ';' after the then branch", elseToken.position, "end the if-statement with ';', or add an 'else' branch: 'if (condition) then else other'");
  } else {
    advance(cursor);
  }
  return {
    ok: true,
    value: {
      kind: "if",
      condition: condition.value,
      thenBranch: thenBranch.value,
      elseBranch,
      position: ifToken.position,
    },
  };
}

/**
 * Parses a match expression: `'match' '(' expression ')' '{' case+ '}'`.
 *
 * Each case is `'case' pattern '=>' expression ';'`, where a pattern is an
 * integer literal, a boolean literal, or the `_` wildcard. Every case body
 * must be terminated by `;`.
 *
 * @param cursor - The shared token cursor, positioned at the `match` keyword.
 * @param parseOr - The top-level expression rule, used for the subject and each case body.
 * @returns The parsed match expression, or a parse diagnostic.
 * @purpose Selects one arm's value by comparing a subject against each pattern in order.
 */
export function parseMatchExpression(
  cursor: Cursor,
  parseOr: ExprRule,
): Result<Expression, TuffError> {
  const matchToken = peek(cursor);
  advance(cursor);
  const open = peek(cursor);
  if (open.type !== "LPAREN") {
    return parseError("expected '(' after 'match'", open.position, "wrap the subject in parentheses: 'match (subject) { case ... => ...; }'");
  }
  advance(cursor);
  const subject = parseOr(cursor, null);
  if (!subject.ok) {
    return subject;
  }
  const close = peek(cursor);
  if (close.type !== "RPAREN") {
    return parseError("expected ')' after the subject", close.position, "close the subject's parentheses before the cases");
  }
  advance(cursor);
  const brace = peek(cursor);
  if (brace.type !== "LBRACE") {
    return parseError("expected '{' after the subject", brace.position, "open the case list with '{': 'match (subject) { case ... => ...; }'");
  }
  advance(cursor);
  const cases: MatchCase[] = [];
  for (;;) {
    const head = peek(cursor);
    if (head.type === "RBRACE") {
      break;
    }
    if (head.type !== "CASE") {
      return parseError("expected 'case'", head.position, "each arm starts with 'case pattern => expression;'");
    }
    const caseToken = head;
    advance(cursor);
    const pattern = parseMatchPattern(cursor);
    if (!pattern.ok) {
      return pattern;
    }
    const arrow = peek(cursor);
    if (arrow.type !== "ARROW") {
      return parseError("expected '=>' after the pattern", arrow.position, "separate the pattern from its body with '=>': 'case pattern => expression;'");
    }
    advance(cursor);
    const body = parseOr(cursor, null);
    if (!body.ok) {
      return body;
    }
    const semicolon = peek(cursor);
    if (semicolon.type !== "SEMICOLON") {
      return parseError("expected ';' after the case body", semicolon.position, "end every case body with ';'");
    }
    advance(cursor);
    cases.push({
      pattern: pattern.value,
      body: body.value,
      position: caseToken.position,
    });
  }
  const end = peek(cursor);
  if (end.type !== "RBRACE") {
    return parseError("expected '}'", end.position, "close the case list with '}'");
  }
  advance(cursor);
  return {
    ok: true,
    value: {
      kind: "match",
      subject: subject.value,
      cases,
      position: matchToken.position,
    },
  };
}

/**
 * Parses a match pattern: an integer literal, a boolean literal, or `_`.
 *
 * @param cursor - The shared token cursor, positioned at the pattern's first token.
 * @returns The parsed pattern, or a parse diagnostic.
 * @purpose Accepts the three pattern forms a match case allows.
 */
function parseMatchPattern(cursor: Cursor): Result<MatchPattern, TuffError> {
  const token = peek(cursor);
  if (token.type === "INT") {
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "int",
        value: Number(tokenValue(token)),
        width: token.width,
        position: token.position,
      },
    };
  }
  if (token.type === "TRUE" || token.type === "FALSE") {
    advance(cursor);
    return {
      ok: true,
      value: {
        kind: "bool",
        value: token.type === "TRUE",
        position: token.position,
      },
    };
  }
  if (token.type === "WILDCARD") {
    advance(cursor);
    return {
      ok: true,
      value: { kind: "wildcard", position: token.position },
    };
  }
  return parseError("expected a pattern", token.position, "a pattern is an integer literal, a boolean literal, or '_'");
}

/**
 * Decide whether the `{ ... }` block at the cursor acts as a statement rather than an expression.
 *
 * @param cursor - The cursor positioned on the opening `{`.
 * @returns True when there is nothing between the block's final `;` and its closing `}` — i.e., the token immediately before the matching `}` is a semicolon.
 * @purpose A block whose body ends in `;}` is a statement; a block with a trailing expression (or no trailing semicolon) remains an expression.
 */
function isStatementBlock(cursor: Cursor): boolean {
  let depth = 0;
  let i = cursor.index;
  while (i < cursor.tokens.length) {
    const t = peekAt(cursor, i - cursor.index);
    if (t.type === "LBRACE") {
      depth++;
    } else if (t.type === "RBRACE") {
      depth--;
      if (depth === 0) {
        return (
          i > cursor.index &&
          peekAt(cursor, i - cursor.index - 1).type === "SEMICOLON"
        );
      }
    }
    i++;
  }
  return false;
}

/**
 * Marks every assignment target inside a re-dispatched 'global.this.' write as global.
 *
 * @param statement - The statement parsed after skipping the 'global this .' prefix.
 * @purpose The re-dispatch parses the write as if it started at the named variable, so the resulting target nodes are plain; this walks them and sets the `global` flag so later stages resolve against the root environment.
 */
function markGlobalTarget(statement: Statement): void {
  const targets: Expression[] = [];
  if (statement.kind === "assign") {
    targets.push(statement.target);
    if (statement.value.kind === "binop") {
      // A compound operator desugars to 'target = target op value'; the
      // desugared read of the target is global too.
      targets.push(statement.value.left);
    }
  } else if (statement.kind === "field_assign" || statement.kind === "index_assign") {
    targets.push(statement.target);
  }
  for (const target of targets) {
    let node: Expression = target;
    while (node.kind === "field" || node.kind === "index") {
      node = node.target;
    }
    if (node.kind === "var") {
      node.global = true;
    }
  }
}
