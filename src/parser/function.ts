import { Err, Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { AstNode, DeclarationAnnotation, FunctionDeclNode, FunctionParameter } from "./ast.ts";
import { parseTypeName } from "./typename.ts";
import { errorAtCurrent, peek, spanFrom, type ParserState } from "./state.ts";

/**
 * Parses a parameter list: '(' [name ':' typeName (',' name ':' typeName)*] ')'.
 * The opening '(' must already be consumed.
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
 * Parses a function declaration: fn name '(' params ')' [':' typeName] '=>' expression.
 * The return annotation is optional; omitting it infers the type from the body.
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
  return Ok({
    kind: "functionDecl",
    name: nameToken.name,
    params: params.value,
    ret,
    body: body.value,
    span: spanFrom(state, first),
  });
}
