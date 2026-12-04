import { type Result } from "../../../core/result";
import { type TuffError } from "../../../core/tuff-error";
import type { TypeAnnotation } from "../../ast/annotation";
import type { Expr, FunctionDeclaration } from "../../ast/ast";
import { alreadyDeclared } from "../base/collection-errors";
import { annotationMismatch } from "../base/errors";
import { returnMutability, returnNotReferenceParam } from "../base/function-errors";
import { type CheckExpr, type Scopes, type StaticBinding, type StaticScope } from "../base/scope";
import { type FunctionBinding, type SignatureType } from "../types/type-model";
import { sameType, type Type } from "../types/type-model";
import { resolveAnnotation } from "../types/resolve";
import { plainInteger } from "../types/integer";

/** Gives the full type of an expression in the given blocks, which may be an array or a struct. */
type TypedExpr = (expr: Expr, scopes: Scopes) => Result<Type, TuffError>;

/** Checks that a value fits a declared type, as a let does, and gives the type it fits. */
export type FitValue = (name: string, position: number, annotated: Type, value: Expr, scopes: Scopes, check: CheckExpr) => Result<Type, TuffError>;

/**
 * Resolves the type a parameter or result declares, and keeps whether it is a reference.
 * @param name The parameter's name, or the function's name for its result.
 * @param annotation The annotation written.
 * @param scopes The enclosing blocks, which hold the struct declarations.
 * @returns Ok with the signature type, or Err if the type is not declared.
 */
function signatureType(name: string, annotation: TypeAnnotation, scopes: Scopes): Result<SignatureType, TuffError> {
  const type = resolveAnnotation(annotation, scopes);
  if (!type.ok) return type;
  return { ok: true, value: { name, type: type.value, reference: annotation.reference } };
}

/**
 * Finds the parameter that a function's body names, when the function returns a reference.
 * @param statement The function declaration.
 * @returns The index of that parameter, or undefined if the result is not a reference or the body names no parameter.
 */
function resultParamOf(statement: FunctionDeclaration): number | undefined {
  if (statement.returnType?.reference === undefined || statement.body.kind !== "name") return undefined;
  const name = statement.body.name;
  const index = statement.params.findIndex((param) => param.name === name);
  return index < 0 ? undefined : index;
}

/**
 * Gives the name a parameter has inside the body: a value of its type, or a reference to a value of its type.
 * @param param The parameter's type.
 * @returns The binding the body sees.
 */
function parameterBinding(param: SignatureType): StaticBinding {
  if (param.reference === undefined) return { kind: "scalar", mutable: false, type: param.type };
  const mutable = param.reference === "mutable";
  return { kind: "reference", mutable: false, refMutable: mutable, target: { kind: "scalar", mutable, type: param.type } };
}

/**
 * Checks a reference-returning body: it must be a reference parameter, of the result's type and with at least its mutability.
 * @param statement The function declaration.
 * @param result The declared result.
 * @param params The parameters' types.
 * @param resultParam The index of the parameter the body names, if any.
 * @returns Ok if the body is valid, or Err describing the failure.
 */
function checkReferenceBody(statement: FunctionDeclaration, result: SignatureType, params: SignatureType[], resultParam: number | undefined): Result<null, TuffError> {
  const param = resultParam === undefined ? undefined : params[resultParam];
  if (param === undefined || param.reference === undefined) return returnNotReferenceParam(statement.name, statement.position);
  if (result.reference === "mutable" && param.reference !== "mutable") return returnMutability(statement.name, statement.position);
  if (!sameType(result.type, param.type)) return annotationMismatch(statement.name, result.type, param.type, statement.position);
  return { ok: true, value: null };
}

/**
 * Checks a function whose result type is inferred from its body. The body is checked before the function is bound, and the name is
 * marked pending while it is checked, so a call of the function inside its own body is a recursive call and is rejected, even when an
 * enclosing block declares a function of the same name.
 * @param statement The function declaration.
 * @param params The parameters' types.
 * @param paramScope The block holding the parameters, which the body sees.
 * @param scope The block that receives the function's name.
 * @param scopes The enclosing blocks, outermost first.
 * @param typed Gives the type of the body, which may be an array or a struct.
 * @returns Ok after binding the name, or Err describing the failure in the body.
 */
function checkInferredBody(
  statement: FunctionDeclaration,
  params: SignatureType[],
  paramScope: StaticScope,
  scope: StaticScope,
  scopes: Scopes,
  typed: TypedExpr,
): Result<FunctionBinding, TuffError> {
  const pending: StaticScope = new Map([[statement.name, { kind: "pending" }]]);
  const inferred = typed(statement.body, [...scopes, pending, paramScope]);
  if (!inferred.ok) return inferred;
  const result: SignatureType = { name: statement.name, type: inferred.value, reference: undefined };
  const binding: FunctionBinding = { kind: "function", params, result, resultParam: undefined, literal: plainInteger(statement.body) };
  scope.set(statement.name, binding);
  return { ok: true, value: binding };
}

/**
 * Binds a function whose result type is known, then checks its body against that type: a reference result must name a reference
 * parameter, and any other body must fit the result type.
 * @param statement The function declaration.
 * @param result The result type the body must give.
 * @param params The parameters' types.
 * @param paramScope The block holding the parameters, which the body sees.
 * @param scope The block that receives the function's name.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks scalar expressions in the body.
 * @param fit Checks that the body fits the result type.
 * @returns Ok with the function's signature after binding the name, or Err describing the failure.
 */
function checkDeclaredResult(
  statement: FunctionDeclaration,
  result: SignatureType,
  params: SignatureType[],
  paramScope: StaticScope,
  scope: StaticScope,
  scopes: Scopes,
  check: CheckExpr,
  fit: FitValue,
): Result<FunctionBinding, TuffError> {
  const resultParam = resultParamOf(statement);
  const callable: FunctionBinding = { kind: "function", params, result, resultParam };
  scope.set(statement.name, callable);

  if (result.reference !== undefined) {
    const checked = checkReferenceBody(statement, result, params, resultParam);
    if (!checked.ok) return checked;
    return { ok: true, value: callable };
  }
  const label = statement.name === "" ? "the function" : statement.name;
  const fitted = fit(label, statement.position, result.type, statement.body, [...scopes, paramScope], check);
  if (!fitted.ok) return fitted;
  return { ok: true, value: callable };
}

/**
 * Checks a function declaration: its parameter and result types, and its body, which must give the result type. The name is bound
 * before the body is checked, so the body may call the function itself. A function written as a value with no declared result is
 * given the result type its context expects, if any, so that its body is fitted to that type like a value.
 * @param statement The function declaration.
 * @param scope The block that receives the function's name.
 * @param scopes The enclosing blocks, outermost first.
 * @param check Checks scalar expressions in the body.
 * @param typed Gives the type of an inferred body, which may be an array or a struct.
 * @param fit Checks that the body fits the declared result type.
 * @param expectedResult The result type the context expects for a function with no declared result, if any.
 * @returns Ok with the function's signature after binding the name, or Err describing the first failure.
 */
export function checkFunctionDeclaration(statement: FunctionDeclaration, scope: StaticScope, scopes: Scopes, check: CheckExpr, typed: TypedExpr, fit: FitValue, expectedResult: Type | undefined): Result<FunctionBinding, TuffError> {
  if (scope.has(statement.name)) return alreadyDeclared(statement.name, statement.position);

  const params: SignatureType[] = [];

  for (const param of statement.params) {
    const type = signatureType(param.name, param.annotation, scopes);
    if (!type.ok) return type;
    params.push(type.value);
  }
  const paramScope: StaticScope = new Map();

  for (const [index, param] of params.entries()) {
    if (paramScope.has(param.name)) return alreadyDeclared(param.name, statement.params[index]?.position ?? statement.position);
    paramScope.set(param.name, parameterBinding(param));
  }

  if (statement.returnType === undefined) {
    if (expectedResult === undefined) return checkInferredBody(statement, params, paramScope, scope, scopes, typed);
    const expected: SignatureType = { name: statement.name, type: expectedResult, reference: undefined };
    return checkDeclaredResult(statement, expected, params, paramScope, scope, scopes, check, fit);
  }

  const result = signatureType(statement.name, statement.returnType, scopes);
  if (!result.ok) return result;
  return checkDeclaredResult(statement, result.value, params, paramScope, scope, scopes, check, fit);
}
