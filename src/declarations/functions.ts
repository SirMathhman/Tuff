import { textAt, isIdentifier, type Token } from "../lex/tokenizer.ts";
import { ok, type Result, type TuffError } from "../errors.ts";
import {
  type Expr,
  type FunctionDecl,
  type FunctionParam,
  type ScalarAnnotation,
} from "../ast.ts";
import { invalidAt, type ExprRule, type Parse } from "../parse/parse-errors.ts";
import { parseAnnotation } from "../parse/annotations.ts";

/**
 * Parses a braced block body, given the statement-list rule, the expression rule, and the value of an empty body.
 */
export type BlockRule = (tokens: Token[], pos: number, depth: number, expr: ExprRule, emptyResult?: Expr) => Parse;

/**
 * The function declarations after the structs, and the index just after them.
 */
export interface FunctionsParsed {
  /** The declarations in source order. */
  functions: FunctionDecl[];
  /** The index of the first token after the declarations. */
  next: number;
}

/**
 * Parses the function declarations that follow the structs: fn name(p : Type, ...) : Type => expr;.
 * @param tokens - The token list of the program.
 * @param start - The index of the first token after the structs.
 * @param expr - The expression rule used for each function body.
 * @param block - The block rule used for each braced body.
 * @returns The declarations and the index after them, or a structured error.
 */
export function parseFunctions(
  tokens: Token[],
  start: number,
  expr: ExprRule,
  block: BlockRule,
): Result<FunctionsParsed, TuffError> {
  const functions: FunctionDecl[] = [];
  let next = start;

  while (textAt(tokens, next) === "fn") {
    const declared = parseFunctionDecl(tokens, next, functions, expr, block);

    if (!declared.ok) {
      return declared;
    }

    functions.push(declared.value.decl);
    next = declared.value.next;
  }

  return ok({ functions, next });
}

/** A parsed function declaration and the index just after it. */
export interface FunctionParsed {
  /** The declaration parsed. */
  decl: FunctionDecl;
  /** The index of the first token after it. */
  next: number;
}

/**
 * Parses one function declaration at pos: fn name(p : Type, ...) : Type => body. Parameters and the return type are scalar types, and the body is one expression or a braced block.
 * @param tokens - The token list of the program.
 * @param pos - The index of the fn keyword.
 * @param earlier - The declarations a name must not repeat.
 * @param expr - The expression rule used for the body.
 * @param block - The block rule used for a braced body.
 * @returns The declaration and the index after it, or a structured error.
 */
export function parseFunctionDecl(
  tokens: Token[],
  pos: number,
  earlier: FunctionDecl[],
  expr: ExprRule,
  block: BlockRule,
): Result<FunctionParsed, TuffError> {
  const name = textAt(tokens, pos + 1);

  if (!isIdentifier(name)) {
    return invalidAt(
      tokens,
      pos + 1,
      "a function name",
      "Write the function name after fn, such as fn add(...) : I32 => ...;.",
    );
  }

  if (earlier.some((decl) => decl.name === name)) {
    return invalidAt(
      tokens,
      pos + 1,
      "a function name not declared before",
      "Give each function a different name.",
    );
  }

  if (textAt(tokens, pos + 2) !== "(") {
    return invalidAt(
      tokens,
      pos + 2,
      "'(' after the function name",
      "Write the parameters between '(' and ')'.",
    );
  }

  const params = parseParams(tokens, pos + 3);

  if (!params.ok) {
    return params;
  }

  const returns: Result<ReturnTypeParsed, TuffError> =
    textAt(tokens, params.value.next) === ":"
      ? parseReturnType(tokens, params.value.next + 1)
      : ok({ type: undefined, next: params.value.next });

  if (!returns.ok) {
    return returns;
  }

  if (textAt(tokens, returns.value.next) !== "=>") {
    return invalidAt(
      tokens,
      returns.value.next,
      "'=>' before the body",
      "Write the body after '=>', such as => first + second;.",
    );
  }

  const bodyStart = returns.value.next + 1;

  const body = textAt(tokens, bodyStart) === "{" ? parseBlockBody(tokens, bodyStart, expr, block, returns.value.type) : expr(tokens, bodyStart, 0);

  if (!body.ok) {
    return body;
  }

  const separator = textAt(tokens, body.value.next);
  const braced = textAt(tokens, bodyStart) === "{";

  if (separator !== ";" && !braced) {
    return invalidAt(
      tokens,
      body.value.next,
      "';' after the function body",
      "End the function declaration with ';', or end a block body with '}'.",
    );
  }

  return ok({
    decl: {
      name,
      params: params.value.params,
      returns: returns.value.type,
      body: body.value.value,
    },
    next: separator === ";" ? body.value.next + 1 : body.value.next,
  });
}

// A block body. It may end without a final expression: a Void body then gives the Void value, and any other body gives 0.
function parseBlockBody(tokens: Token[], pos: number, expr: ExprRule, block: BlockRule, returns: ScalarAnnotation | "Void" | undefined): Parse {
  const isVoid = returns === "Void";

  if (isVoid && textAt(tokens, pos + 1) === "}") {
    return ok({ value: { kind: "void" }, next: pos + 2 });
  }

  const inner = block(tokens, pos + 1, 1, expr, isVoid ? { kind: "void" } : { kind: "number", value: 0 });

  if (!inner.ok) {
    return inner;
  }

  if (textAt(tokens, inner.value.next) !== "}") {
    return invalidAt(tokens, inner.value.next, "'}' to close the body", "Close the function body with '}'.");
  }

  return ok({ value: inner.value.value, next: inner.value.next + 1 });
}

interface ReturnTypeParsed {
  type: ScalarAnnotation | "Void" | undefined;
  next: number;
}

interface ParamsParsed {
  params: FunctionParam[];
  next: number;
}

// The parameters from pos through the closing ')': name : Type, separated by commas, each name used once.
function parseParams(
  tokens: Token[],
  pos: number,
): Result<ParamsParsed, TuffError> {
  const params: FunctionParam[] = [];

  if (textAt(tokens, pos) === ")") {
    return ok({ params, next: pos + 1 });
  }

  let next = pos;

  while (true) {
    const name = textAt(tokens, next);

    if (!isIdentifier(name)) {
      return invalidAt(
        tokens,
        next,
        "a parameter name",
        "Write each parameter as name : Type, such as first : I32.",
      );
    }

    if (params.some((param) => param.name === name)) {
      return invalidAt(
        tokens,
        next,
        "a parameter name not used before in this function",
        "Give each parameter a different name.",
      );
    }

    if (textAt(tokens, next + 1) !== ":") {
      return invalidAt(
        tokens,
        next + 1,
        "':' after the parameter name",
        "Write each parameter as name : Type.",
      );
    }

    const type = parseParamType(tokens, next + 2);

    if (!type.ok) {
      return type;
    }

    params.push({ name, annotation: type.value.type });
    next = type.value.next;

    if (textAt(tokens, next) === ")") {
      return ok({ params, next: next + 1 });
    }

    if (textAt(tokens, next) !== ",") {
      return invalidAt(
        tokens,
        next,
        "',' or ')' after the parameter",
        "Separate parameters with ',' and close the list with ')'.",
      );
    }

    next += 1;
  }
}

// A return type: Void, or a sized integer type or Bool.
function parseReturnType(tokens: Token[], start: number): Result<ReturnTypeParsed, TuffError> {
  if (textAt(tokens, start) === "Void") {
    return ok({ type: "Void", next: start + 1 });
  }

  return parseScalarType(tokens, start);
}

interface ScalarParsed {
  type: ScalarAnnotation;
  next: number;
}

// A parameter type: a sized integer type, Bool, or a function type. Struct and array types are not allowed here yet.
function parseParamType(
  tokens: Token[],
  start: number,
): Result<ParamTypeParsed, TuffError> {
  const annotation = parseAnnotation(tokens, start);

  if (!annotation.ok) {
    return annotation;
  }

  const type = annotation.value.annotation;

  if (typeof type === "string" || type.kind === "function") {
    return ok({ type, next: annotation.value.next });
  }

  return invalidAt(
    tokens,
    start,
    "a sized integer type, Bool, or a function type",
    "Declare each parameter as a sized integer, Bool, or a function type such as &(I32) => I32.",
  );
}

interface ParamTypeParsed {
  type: FunctionParam["annotation"];
  next: number;
}

// A return type: a sized integer type or Bool. Struct, array, and function types are not allowed here.
function parseScalarType(
  tokens: Token[],
  start: number,
): Result<ScalarParsed, TuffError> {
  const annotation = parseAnnotation(tokens, start);

  if (!annotation.ok) {
    return annotation;
  }

  if (typeof annotation.value.annotation !== "string") {
    return invalidAt(
      tokens,
      start,
      "a sized integer type or Bool",
      "Declare parameter and return types as a sized integer or Bool, such as I32.",
    );
  }

  return ok({ type: annotation.value.annotation, next: annotation.value.next });
}
