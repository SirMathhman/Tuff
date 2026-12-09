import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type {
  AstNode,
  DeclarationAnnotation,
  FunctionDeclNode,
  FunctionParameter,
  LambdaNode,
  TypeAliasDeclNode,
} from "./ast.ts";
import { isTypeName, parseTypeName } from "./typename.ts";
import { errorAtCurrent, peek, spanFrom, type ParserState } from "./state.ts";

/**
 * Parses a parameter list: '(' [name ':' typeName (',' name ':' typeName)*] ')'.
 * The opening '(' must already be consumed. Every name must be fresh, the rule
 * type parameters already follow: one body scope holds one binding per name,
 * and a duplicate would silently hide the first from every read in the body.
 * @param state - The parser state, positioned just after '('.
 * @returns The parsed parameters or a diagnostic error.
 */
function parseParameters(state: ParserState): Result<FunctionParameter[], Diagnostic> {
  const params: FunctionParameter[] = [];
  if (peek(state)?.kind === "rightParen") {
    state.pos++;
    return Ok(params);
  }
  while (true) {
    const token = peek(state);
    if (!token || token.kind !== "identifier") {
      return Err(
        errorAtCurrent(
          state,
          "Expected a parameter name",
          "each parameter is written 'name : Type'",
          "use an identifier as the parameter name",
        ),
      );
    }
    if (params.some((param) => param.name === token.name)) {
      return Err(
        errorAtCurrent(
          state,
          `Parameter '${token.name}' is declared twice`,
          "a signature gives each parameter its own name, so a duplicate would leave one body scope holding two bindings under a name",
          "remove the duplicate or rename one",
        ),
      );
    }
    state.pos++;
    if (peek(state)?.kind !== "colon") {
      return Err(
        errorAtCurrent(
          state,
          `Expected ':' after parameter '${token.name}'`,
          "every parameter declares its demanded type",
          `write '${token.name} : Type'`,
        ),
      );
    }
    state.pos++;
    // A struct name parses here so the checker can reject it with a real
    // diagnostic instead of a misleading base-types-only syntax error.
    const annotation = parseTypeName(state, true);
    if (!annotation.ok) return annotation;
    params.push({ kind: "parameter", name: token.name, annotation: annotation.value });
    const next = peek(state);
    if (next?.kind === "comma") {
      state.pos++;
      continue;
    }
    if (next?.kind === "rightParen") {
      state.pos++;
      return Ok(params);
    }
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or ')' between parameters",
        "parameters are separated by commas and closed by ')'",
        "separate the parameters with ','",
      ),
    );
  }
}

/**
 * Parses a call argument list: '(' [expression (',' expression)*] ')'.
 * The opening '(' must already be consumed.
 * @param state - The parser state, positioned just after '('.
 * @returns The parsed arguments or a diagnostic error.
 */
export function parseCallArguments(state: ParserState): Result<AstNode[], Diagnostic> {
  state.pos++; // consume '('
  const args: AstNode[] = [];
  if (peek(state)?.kind === "rightParen") {
    state.pos++;
    return Ok(args);
  }
  while (true) {
    const arg = state.dispatch.expression(state);
    if (!arg.ok) return arg;
    args.push(arg.value);
    const next = peek(state);
    if (next?.kind === "comma") {
      state.pos++;
      continue;
    }
    if (next?.kind === "rightParen") {
      state.pos++;
      return Ok(args);
    }
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or ')' between arguments",
        "arguments are separated by commas and closed by ')'",
        "separate the arguments with ','",
      ),
    );
  }
}

/**
 * Parses the type-parameter list written between a declaration's name and its
 * signature or target — 'fn f<T>(' or 'type Pair<T> =': '<' name (',' name)* '>'.
 * Each name must be fresh and must not name a base type, struct, or alias,
 * since those names already resolve in the annotation positions a type
 * parameter stands in.
 * @param state - The parser state, positioned at '<'.
 * @returns The parsed type-parameter names, or a diagnostic error.
 */
export function parseTypeParams(state: ParserState): Result<string[], Diagnostic> {
  state.pos++; // consume '<'
  const names: string[] = [];
  for (;;) {
    const token = peek(state);
    if (!token || token.kind !== "identifier") {
      return Err(
        errorAtCurrent(
          state,
          "Expected a type-parameter name",
          "each type parameter is written as a bare name between '<' and '>'",
          "use an identifier that is not a keyword, e.g. 'fn f<T>(...)'",
        ),
      );
    }
    if (
      isTypeName(token.name) ||
      state.structNames.has(token.name) ||
      state.typeAliasNames.has(token.name)
    ) {
      return Err(
        errorAtCurrent(
          state,
          `Type parameter '${token.name}' cannot use a base type, struct, or alias name`,
          "a type parameter's name resolves in every annotation position inside the declaration, where base, struct, and alias names already resolve",
          `rename the type parameter, e.g. 'fn f<T>(...)'`,
        ),
      );
    }
    if (names.includes(token.name)) {
      return Err(
        errorAtCurrent(
          state,
          `Type parameter '${token.name}' is declared twice`,
          "each type parameter of one declaration has its own name",
          "remove the duplicate or rename one",
        ),
      );
    }
    state.pos++;
    names.push(token.name);
    const next = peek(state);
    if (next?.kind === "comma") {
      state.pos++;
      continue;
    }
    if (next?.kind === "operator" && next.operator === ">") {
      state.pos++;
      return Ok(names);
    }
    return Err(
      errorAtCurrent(
        state,
        "Expected ',' or '>' between type parameters",
        "type parameters are separated by commas and closed by '>'",
        "separate them with ',' and close the list with '>'",
      ),
    );
  }
}

/**
 * Tests whether the '(' at the parser's position opens an anonymous function:
 * an empty parameter list followed by '=>', an identifier followed by ':' (the
 * first parameter's demanded type), or a lone identifier followed by ')' and
 * '=>' — the last shape commits so the parameter parser reports the missing
 * ':' rather than a confusing error after the group. No expression shape
 * writes ':' or '=>' after a parenthesized group, so no valid program changes
 * meaning; nothing is consumed unless the shape matches.
 * @param state - The parser state, positioned at '('.
 * @returns True when an anonymous function starts here.
 */
export function startsLambda(state: ParserState): boolean {
  const [open, first, second, third] = state.tokens.slice(state.pos, state.pos + 4);
  if (!open || open.kind !== "leftParen") return false;
  if (!first) return false;
  if (first.kind === "rightParen") return second?.kind === "arrow";
  if (first.kind !== "identifier") return false;
  if (second?.kind === "colon") return true;
  return second?.kind === "rightParen" && third?.kind === "arrow";
}

/**
 * Parses an anonymous function: '(' params ')' [':' typeName] '=>' expression.
 * The parameter list parses exactly as a named function's; the body is an
 * expression, and a braced block works because a block is an expression.
 * @param state - The parser state, positioned at '('.
 * @returns The parsed lambda node or a diagnostic error.
 */
export function parseLambda(state: ParserState): Result<LambdaNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume '('
  const params = parseParameters(state);
  if (!params.ok) return params;
  let ret: DeclarationAnnotation | undefined;
  if (peek(state)?.kind === "colon") {
    state.pos++;
    // Struct names parse like in parameters; the checker rejects them with a
    // real diagnostic naming the call boundary.
    const annotation = parseTypeName(state, true);
    if (!annotation.ok) return annotation;
    ret = annotation.value;
  }
  if (peek(state)?.kind !== "arrow") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '=>' after the anonymous function's signature",
        "an expression-body function separates its signature from the body with '=>'",
        "add '=>' followed by the body expression",
      ),
    );
  }
  state.pos++;
  const body = state.dispatch.expression(state);
  if (!body.ok) return body;
  return Ok({
    kind: "lambda",
    params: params.value,
    ret,
    body: body.value,
    span: spanFrom(state, first),
  });
}

/**
 * Parses a function declaration: fn name ['<' type parameters '>'] '(' params
 * ')' [':' typeName] '=>' expression. The return annotation is optional;
 * omitting it infers the type from the body. Type parameters scope the whole
 * signature and body: an annotation inside the function names them.
 * @param state - The parser state, positioned at 'fn'.
 * @returns The parsed declaration node or a diagnostic error.
 */
export function parseFunction(state: ParserState): Result<FunctionDeclNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume 'fn'
  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected identifier after 'fn'",
        "a function needs a callable name that is not a keyword",
        "write 'fn name(...) : Type => expr'",
      ),
    );
  }
  state.pos++;
  const typeParams = parseOptionalTypeParams(state);
  if (!typeParams.ok) return typeParams;
  if (peek(state)?.kind !== "leftParen") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '(' after the function name",
        "every function declares its parameter list",
        `write 'fn ${nameToken.name}()' with parentheses`,
      ),
    );
  }
  state.pos++;
  const params = parseParameters(state);
  if (!params.ok) return params;
  let ret: DeclarationAnnotation | undefined;
  if (peek(state)?.kind === "colon") {
    state.pos++;
    // Struct names parse like in parameters; the checker rejects them with a
    // real diagnostic naming the call boundary.
    const annotation = parseTypeName(state, true);
    if (!annotation.ok) return annotation;
    ret = annotation.value;
  }
  if (peek(state)?.kind !== "arrow") {
    return Err(
      errorAtCurrent(
        state,
        "Expected '=>' before the function body",
        "an expression-body function separates its signature from the body with '=>'",
        "add '=>' after the parameter list or return type",
      ),
    );
  }
  state.pos++;
  const body = state.dispatch.expression(state);
  if (!body.ok) return body;
  popTypeParams(state, typeParams.value);
  return Ok({
    kind: "functionDecl",
    name: nameToken.name,
    ...(typeParams.value === undefined ? {} : { typeParams: typeParams.value }),
    params: params.value,
    ret,
    body: body.value,
    span: spanFrom(state, first),
  });
}

/**
 * Opens a declaration's type-parameter list: '<' name (',' name)* '>' between
 * the declaration's name and its signature or target. The parsed names ride
 * ParserState.typeParams while the body or target annotation parses, where
 * they resolve; popTypeParams ends the scope afterward.
 * @param state - The parser state, positioned after the declaration's name.
 * @returns The parsed type-parameter names, undefined when no list was
 * written, or a diagnostic error.
 */
export function parseOptionalTypeParams(
  state: ParserState,
): Result<string[] | undefined, Diagnostic> {
  const after = peek(state);
  if (after?.kind !== "operator" || after.operator !== "<") return Ok(undefined);
  const parsed = parseTypeParams(state);
  if (!parsed.ok) return parsed;
  state.typeParams.push(...parsed.value);
  return Ok(parsed.value);
}

/**
 * Ends the type-parameter scope parseOptionalTypeParams opened, innermost
 * first.
 * @param state - The parser state.
 * @param typeParams - The names the declaration parsed, undefined when none
 * were written.
 */
export function popTypeParams(state: ParserState, typeParams: readonly string[] | undefined): void {
  for (let i = 0; i < (typeParams?.length ?? 0); i++) state.typeParams.pop();
}

/**
 * Scans a type-argument list: '<' name (',' name)* '>' followed by the closing
 * token — '(' for a generic call, '{' for a generic struct literal. Nothing is
 * consumed unless the whole shape matches, so a '<' that opens a comparison or
 * any other construct falls through untouched.
 * @param state - The parser state, positioned after the name.
 * @param closer - The token that must follow '>': a call's '(' or a struct
 * literal's '{'.
 * @returns The type-argument names, or undefined when no instantiation starts here.
 */
export function scanTypeArgs(
  state: ParserState,
  closer: "leftParen" | "leftBrace" = "leftParen",
): string[] | undefined {
  const open = peek(state);
  if (!open || open.kind !== "operator" || open.operator !== "<") return undefined;
  const names: string[] = [];
  let p = state.pos + 1;
  for (;;) {
    const token = state.tokens[p];
    if (!token || token.kind !== "identifier") return undefined;
    names.push(token.name);
    p++;
    if (state.tokens[p]?.kind === "comma") {
      p++;
      continue;
    }
    break;
  }
  const close = state.tokens[p];
  if (!close || close.kind !== "operator" || close.operator !== ">") return undefined;
  if (state.tokens[p + 1]?.kind !== closer) return undefined;
  state.pos = p + 1; // sit on the closing token so its consumer reads it
  return names;
}

/**
 * Parses a type alias declaration: 'type' name ['<' type parameters '>'] '='
 * typeName. The name becomes usable in every annotation position its target's
 * own names are, and the alias is a pure expansion: it names the target type
 * itself. Type parameters scope the target annotation: it names them, and
 * every use instantiates them by writing one type argument per parameter.
 * @param state - The parser state, positioned at 'type'.
 * @returns The parsed declaration node or a diagnostic error.
 */
export function parseTypeAlias(state: ParserState): Result<TypeAliasDeclNode, Diagnostic> {
  const first = state.pos;
  state.pos++; // consume 'type'
  const nameToken = peek(state);
  if (!nameToken || nameToken.kind !== "identifier") {
    return Err(
      errorAtCurrent(
        state,
        "Expected identifier after 'type'",
        "a type alias needs a name that is not a keyword",
        "write 'type Count = I32'",
      ),
    );
  }
  state.pos++;
  const typeParams = parseOptionalTypeParams(state);
  if (!typeParams.ok) return typeParams;
  const assign = peek(state);
  if (!assign || assign.kind !== "assign") {
    return Err(
      errorAtCurrent(
        state,
        `Expected '=' after type name '${nameToken.name}'`,
        "a type alias names the annotation written after '='",
        "write '=' followed by the type, e.g. 'type Count = I32'",
      ),
    );
  }
  state.pos++;
  const annotation = parseTypeName(state, true);
  popTypeParams(state, typeParams.value);
  if (!annotation.ok) return annotation;
  return Ok({
    kind: "typeAlias",
    name: nameToken.name,
    ...(typeParams.value === undefined ? {} : { typeParams: typeParams.value }),
    annotation: annotation.value,
    span: spanFrom(state, first),
  });
}
