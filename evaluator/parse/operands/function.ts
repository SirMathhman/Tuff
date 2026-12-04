import { type Result } from "../../../core/result";
import { invalidSource, type TuffError } from "../../../core/tuff-error";
import type { TypeAnnotation } from "../../ast/annotation";
import type { Expr, FunctionDeclaration, FunctionParam } from "../../ast/ast";
import { valueAndSemicolon } from "../base/assignment";
import { describeFound, isCloser, type Cursor, type ParseExpression } from "../base/cursor";
import { annotation } from "../types/annotation";

/**
 * Reads the type after a colon that a parameter or the function must have.
 * @param cursor The read position, at the colon.
 * @param name The name the type belongs to, for error messages.
 * @param fix How to write the type, for the error message.
 * @returns Ok with the annotation, or Err if the colon or the type is missing.
 */
function requiredAnnotation(cursor: Cursor, name: string, fix: string): Result<TypeAnnotation, TuffError> {
  const declared = annotation(cursor);
  if (!declared.ok) return declared;

  if (declared.value === undefined) {
    const found = cursor.tokens[cursor.index];
    return invalidSource(found?.position ?? cursor.sourceLength, {
      message: `Expected ":" and a type after "${name}".`,
      context: `${describeFound(found)} where ":" should follow "${name}"`,
      why: "A function declares the type of each parameter and of its result, each written after a colon.",
      fix,
    });
  }
  return { ok: true, value: declared.value };
}

/**
 * Parses one parameter, `name : Type`.
 * @param cursor The read position, at the parameter's name.
 * @returns Ok with the parameter, or Err describing the failure.
 */
function parameter(cursor: Cursor): Result<FunctionParam, TuffError> {
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: "Expected a parameter name in a function declaration.",
      context: `${describeFound(nameToken)} where a parameter name should be`,
      why: "A function lists its parameters by name, each followed by its type.",
      fix: "Write each parameter as name : Type, such as first : I32.",
    });
  }
  cursor.index++;
  const declared = requiredAnnotation(cursor, nameToken.name, `Write a colon and the type, such as ${nameToken.name} : I32.`);
  if (!declared.ok) return declared;
  return { ok: true, value: { name: nameToken.name, annotation: declared.value, position: nameToken.position } };
}

/**
 * Parses the comma-separated parameters of a function, up to but not including the closing parenthesis.
 * @param cursor The read position, just past the opening parenthesis.
 * @returns Ok with the parameters, or Err describing the failure.
 */
function parameterList(cursor: Cursor): Result<FunctionParam[], TuffError> {
  const params: FunctionParam[] = [];
  if (isCloser(cursor.tokens[cursor.index], ")")) return { ok: true, value: params };

  for (;;) {
    const param = parameter(cursor);
    if (!param.ok) return param;
    params.push(param.value);
    if (cursor.tokens[cursor.index]?.kind !== "comma") return { ok: true, value: params };
    cursor.index++;
  }
}

/**
 * Parses the parenthesized parameters of a function, `(name : Type, ...)`.
 * @param cursor The read position, at the opening parenthesis.
 * @param name The function's name, for error messages.
 * @returns Ok with the parameters, or Err if a parenthesis is missing.
 */
function parameterSection(cursor: Cursor, name: string): Result<FunctionParam[], TuffError> {
  const open = cursor.tokens[cursor.index];

  if (open?.kind !== "paren" || open.paren !== "(") {
    return invalidSource(open?.position ?? cursor.sourceLength, {
      message: `Expected "(" after the function name "${name}".`,
      context: `${describeFound(open)} where "(" should follow "${name}"`,
      why: "The parameters of a function are listed in parentheses after its name.",
      fix: `Write "(" after the name, such as fn ${name}() : I32 => 1;.`,
    });
  }
  cursor.index++;

  const params = parameterList(cursor);
  if (!params.ok) return params;

  if (!isCloser(cursor.tokens[cursor.index], ")")) {
    const found = cursor.tokens[cursor.index];
    return invalidSource(found?.position ?? cursor.sourceLength, {
      message: `Expected ")" to close the parameters of "${name}".`,
      context: `${describeFound(found)} where ")" should close the parameters`,
      why: "The parameters are enclosed in parentheses, separated by commas, so the closing parenthesis is required after the last one.",
      fix: `Write ")" after the parameters, such as fn ${name}(first : I32) : I32 => first;.`,
    });
  }
  cursor.index++;
  return params;
}

/**
 * Parses the body after the result type: `=> expression;`.
 * @param cursor The read position, at the arrow.
 * @param name The function's name, for error messages.
 * @param parseExpression Parses the body expression.
 * @returns Ok with the body, or Err describing the failure.
 */
function bodySection(cursor: Cursor, name: string, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const arrow = cursor.tokens[cursor.index];

  if (arrow?.kind !== "arrow") {
    return invalidSource(arrow?.position ?? cursor.sourceLength, {
      message: `Expected "=>" before the body of "${name}".`,
      context: `${describeFound(arrow)} where "=>" should follow the result type`,
      why: "The body of a function is an expression written after =>.",
      fix: `Write "=>" and an expression, such as fn ${name}() : I32 => 1;.`,
    });
  }
  cursor.index++;
  return valueAndSemicolon<Expr>(cursor, parseExpression, name, `End the function with ";", such as fn ${name}() : I32 => 1;.`);
}

/**
 * Parses a function declaration, `fn name(params) : Type => expression;`.
 * @param cursor The read position, at the fn keyword.
 * @param parseExpression Parses the body expression.
 * @returns Ok with the declaration, or Err describing the failure.
 */
export function functionDeclaration(cursor: Cursor, parseExpression: ParseExpression): Result<FunctionDeclaration, TuffError> {
  const keyword = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];

  if (nameToken?.kind !== "identifier") {
    return invalidSource(nameToken?.position ?? cursor.sourceLength, {
      message: 'Expected a name after "fn".',
      context: `${describeFound(nameToken)} where the function's name should be`,
      why: "A function declaration names the function it declares.",
      fix: "Write a name after fn, such as fn add(first : I32, second : I32) : I32 => first + second;.",
    });
  }
  const name = nameToken.name;
  cursor.index++;

  const params = parameterSection(cursor, name);
  if (!params.ok) return params;

  let returnType: TypeAnnotation | undefined;

  if (cursor.tokens[cursor.index]?.kind !== "arrow") {
    const declared = requiredAnnotation(cursor, name, "Write a colon and the result type after the parameters, such as : I32.");
    if (!declared.ok) return declared;
    returnType = declared.value;
  }

  const body = bodySection(cursor, name, parseExpression);
  if (!body.ok) return body;
  return {
    ok: true,
    value: { kind: "fn", name, params: params.value, returnType, body: body.value, position: keyword },
  };
}

/**
 * Parses a function used as a value, `fn name(params) : Type => expression` or `fn(params) : Type => expression`. Unlike the
 * statement form, the body is an expression with no semicolon of its own, so the enclosing declaration or operand ends it.
 * @param cursor The read position, at the fn keyword.
 * @param parseExpression Parses the body expression.
 * @returns Ok with the function, or Err describing the failure.
 */
export function functionOperand(cursor: Cursor, parseExpression: ParseExpression): Result<Expr, TuffError> {
  const keyword = cursor.tokens[cursor.index]?.position ?? cursor.sourceLength;
  cursor.index++;
  const nameToken = cursor.tokens[cursor.index];
  const name = nameToken?.kind === "identifier" ? nameToken.name : "";
  if (nameToken?.kind === "identifier") cursor.index++;
  const label = name === "" ? "fn" : name;

  const params = parameterSection(cursor, label);
  if (!params.ok) return params;

  let returnType: TypeAnnotation | undefined;

  if (cursor.tokens[cursor.index]?.kind !== "arrow") {
    const declared = requiredAnnotation(cursor, label, `Write a colon and the result type after the parameters, such as : I32.`);
    if (!declared.ok) return declared;
    returnType = declared.value;
  }

  const arrow = cursor.tokens[cursor.index];

  if (arrow?.kind !== "arrow") {
    return invalidSource(arrow?.position ?? cursor.sourceLength, {
      message: `Expected "=>" before the body of the function "${label}".`,
      context: `${describeFound(arrow)} where "=>" should follow the result type`,
      why: "The body of a function is an expression written after =>.",
      fix: `Write "=>" and an expression, such as fn(first : I32) : I32 => first.`,
    });
  }
  cursor.index++;
  const body = parseExpression(cursor);
  if (!body.ok) return body;
  return { ok: true, value: { kind: "fn", name, params: params.value, returnType, body: body.value, position: keyword } };
}
